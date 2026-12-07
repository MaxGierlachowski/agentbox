import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type CloudConfig,
  EDGE_IDENTITY_HEADER,
  issueClaimToken,
  issueEdgeIdentity,
} from "@workspace/box-cloud"
import { openDb, schema } from "@workspace/infra/db"
import { SecretStore } from "@workspace/infra/secrets"
import { eq } from "drizzle-orm"
import { Auth, hashToken } from "../auth/auth"
import { type Config, loadConfig } from "../config"
import { DeviceService } from "../devices/service"
import { Kv } from "../kv"
import { createApp } from "../server/app"
import { createRouter } from "../server/router"
import type { Services } from "../services"
import { CALLBACK_TOKEN_REF, cloudClaim } from "./claim"
import { clearTokens, readStash, stashTokens } from "./host"
import { Reporter } from "./reporter"

// Fixed Ed25519 test keys (PKCS#8 / raw, base64url). Never used outside these tests.
const CLAIM_KEY = {
  privateKey: "MC4CAQAwBQYDK2VwBCIEIFgyXYLYlb8-PwPB-8n15BHQR44xu9uDDXxJHiXwkX78",
  publicKey: "JcbyEvODRNoA3tMgt6pYzWB-QQL10VTUke2_FsgYyuQ",
}
const EDGE_KEY = {
  privateKey: "MC4CAQAwBQYDK2VwBCIEIJpKS1yDlOHUHgkh4yDNh7ExFe4x3Fy9vw65_jx-RNIH",
  publicKey: "DgBbnx65xkTxTpHY7Dv0xOfTeWoNf_BQma54NXEpCyI",
}
const OTHER_KEY = {
  privateKey: "MC4CAQAwBQYDK2VwBCIEIIvAWs26lsURcvZbOwyKgZW_8YFoxcUJUPkiS3J-0qAX",
  publicKey: "8DGSLo1aj97-1dmAIpRpmsUhZlDtQgnDsqNiu6wFs-E",
}
const PROXY = "proxy-secret-for-tests"
const CLI = "cli-secret-token"
const EDGE_ID = "e".repeat(64)
const PHONE_ID = "a".repeat(64)
const BOX = "box_1"
const USER = { boxId: BOX, userId: "usr_1", email: "Ada@Example.org" }

const CLOUD: CloudConfig = {
  cloud: { enabled: true, box_id: BOX, claim_public_keys: [CLAIM_KEY.publicKey] },
  edge: { endpoint_id: EDGE_ID, public_keys: [EDGE_KEY.publicKey] },
  callback: { url: "https://app.example.org/api/box/callback" },
}

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentbox-cloud-"))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const claimToken = (o: Partial<Parameters<typeof issueClaimToken>[0]> = {}) =>
  issueClaimToken({ ...USER, jti: "j".repeat(16), privateKey: CLAIM_KEY.privateKey, ...o })
const edgeToken = (o: Partial<Parameters<typeof issueEdgeIdentity>[0]> = {}) =>
  issueEdgeIdentity({ ...USER, privateKey: EDGE_KEY.privateKey, ...o })

async function setup(cloud: CloudConfig | null = CLOUD) {
  const config: Config = {
    ...loadConfig("production", { dataDir: dir, etcDir: dir, runtimeDir: dir, home: dir }),
    cloud,
  }
  const db = openDb(":memory:")
  const auth = new Auth(db, config, CLI)
  const devices = new DeviceService(db, config)
  const secrets = new SecretStore(join(dir, "secrets"), 10)
  await secrets.openUnattended()
  const kv = new Kv(db)
  const deps = { cloud, auth, devices, secrets, kv }
  const services = {
    auth,
    devices,
    cloudClaim: (input) => cloudClaim(deps, input),
  } as Partial<Services> as Services
  const app = createApp({
    config,
    auth,
    router: createRouter(services),
    devices,
    proxySecret: () => PROXY,
    webRoot: null,
  })
  /** Through Caddy's iroh listener (proxy secret + via) unless `via` says otherwise. */
  const call = (
    path: string,
    o: { via?: "iroh" | "local" | "lan" | "direct"; headers?: Record<string, string> } = {},
  ) => {
    const headers: Record<string, string> = { host: "127.0.0.1:7777", ...o.headers }
    if ((o.via ?? "iroh") !== "direct") {
      headers["x-agentbox-proxy-secret"] = PROXY
      headers["x-agentbox-via"] = o.via ?? "iroh"
      headers.host = "box.example.org"
    }
    return app.fetch(new Request(`http://127.0.0.1:7777${path}`, { headers }))
  }
  return { db, auth, devices, secrets, kv, deps, call, app }
}

async function claimed(cloud: CloudConfig | null = CLOUD) {
  const s = await setup(cloud)
  await cloudClaim(s.deps, {
    claimToken: await claimToken(),
    trustedDevice: EDGE_ID,
    callbackToken: "callback-secret",
  })
  return s
}

describe("cloud claim", () => {
  test("creates a passwordless cloud owner, trusts the edge and keeps the callback token", async () => {
    const { auth, db, secrets, deps } = await claimed()
    const owner = auth.owner()
    expect(owner).toMatchObject({
      email: "ada@example.org",
      name: "Ada",
      authProvider: "cloud",
      externalId: "usr_1",
      passwordHash: "",
    })
    expect(await auth.verifyPassword("")).toBe(false)
    const devices = db.select().from(schema.devices).all()
    expect(devices).toMatchObject([{ irohId: EDGE_ID, kind: "edge", revokedAt: null }])
    expect(secrets.reveal(CALLBACK_TOKEN_REF)).toBe("callback-secret")
    // The edge is not shown as a user device.
    expect(deps.devices.list()).toEqual([])
    // Idempotent: the same user again changes nothing.
    const again = await cloudClaim(deps, { claimToken: await claimToken(), trustedDevice: EDGE_ID })
    expect(again.alreadyClaimed).toBe(true)
    expect(db.select().from(schema.users).all()).toHaveLength(1)
    expect(db.select().from(schema.devices).all()).toHaveLength(1)
  })

  test("a claim token is single use", async () => {
    const { db, deps } = await claimed()
    db.delete(schema.users).run()
    await expect(
      cloudClaim(deps, { claimToken: await claimToken(), trustedDevice: EDGE_ID }),
    ).rejects.toThrow("already used")
  })

  test("rejects foreign keys, other boxes, another edge, another owner and self-hosted boxes", async () => {
    const { deps, auth } = await setup()
    const reject = async (input: { claimToken: string; trustedDevice?: string }, msg: string) =>
      expect(cloudClaim(deps, { trustedDevice: EDGE_ID, ...input })).rejects.toThrow(msg)
    await reject(
      { claimToken: await claimToken({ privateKey: OTHER_KEY.privateKey }) },
      "signature",
    )
    await reject({ claimToken: await claimToken({ boxId: "box_2" }) }, "another box")
    await reject({ claimToken: await claimToken({ at: 1_000_000 }) }, "expired")
    await reject({ claimToken: await edgeToken() }, "")
    await reject({ claimToken: await claimToken(), trustedDevice: PHONE_ID }, "endpoint_id")
    expect(auth.owner()).toBeNull()
    await auth.createOwner({ name: "Bob", email: "bob@example.org", password: "x".repeat(12) })
    await reject({ claimToken: await claimToken() }, "another owner")
    const selfHosted = await setup(null)
    await expect(
      cloudClaim(selfHosted.deps, { claimToken: await claimToken(), trustedDevice: EDGE_ID }),
    ).rejects.toThrow("Not a cloud box")
  })

  test("only the CLI token may claim through the API", async () => {
    const { app, auth } = await setup()
    const claim = async (authorization?: string) =>
      app.fetch(
        new Request("http://127.0.0.1:7777/api/rpc/admin/cloudClaim", {
          method: "POST",
          headers: {
            host: "127.0.0.1:7777",
            "content-type": "application/json",
            ...(authorization ? { authorization } : {}),
          },
          body: JSON.stringify({
            json: { claimToken: await claimToken(), trustedDevice: EDGE_ID },
          }),
        }),
      )
    expect((await claim()).status).toBe(401)
    expect(auth.owner()).toBeNull()
    const ok = await claim(`Bearer ${CLI}`)
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { json: unknown }).json).toEqual({
      email: "ada@example.org",
      alreadyClaimed: false,
    })
  })

  test("cloud mode has no /setup page and no claim API", async () => {
    const { call, app } = await setup()
    expect((await call("/setup/", { via: "local" })).status).toBe(404)
    const res = await app.fetch(
      new Request("http://127.0.0.1:7777/api/setup/claim", {
        method: "POST",
        headers: { host: "127.0.0.1:7777", "content-type": "application/json" },
        body: "{}",
      }),
    )
    expect(res.status).toBe(404)
  })
})

describe("edge identity", () => {
  const me = (
    s: Awaited<ReturnType<typeof setup>>,
    headers: Record<string, string>,
    via?: "iroh" | "local" | "lan" | "direct",
  ) => s.call("/api/rpc/auth/me", { via, headers })

  test("from the trusted edge on the iroh listener it signs in the owner and sets a session", async () => {
    const s = await claimed()
    const res = await me(s, {
      "x-iroh-remote-id": EDGE_ID,
      [EDGE_IDENTITY_HEADER]: await edgeToken(),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { json: unknown }).json).toMatchObject({
      login: "ada@example.org",
      via: "session",
      hasPassword: false,
    })
    const cookie = res.headers.get("set-cookie") ?? ""
    expect(cookie).toContain("agentbox_session=")
    expect(cookie).toContain("HttpOnly")
    // With a valid session cookie no second session is created.
    const token = cookie.match(/agentbox_session=([^;]+)/)?.[1] ?? ""
    const again = await me(s, {
      "x-iroh-remote-id": EDGE_ID,
      [EDGE_IDENTITY_HEADER]: await edgeToken(),
      cookie: `agentbox_session=${token}`,
    })
    expect(again.status).toBe(200)
    expect(again.headers.get("set-cookie")).toBeNull()
    // Forward auth for Hermes UI and the browser works the same way.
    const check = await s.call("/api/auth/check", {
      headers: { "x-iroh-remote-id": EDGE_ID, [EDGE_IDENTITY_HEADER]: await edgeToken() },
    })
    expect(check.status).toBe(200)
  })

  test("every other combination is ignored", async () => {
    const s = await claimed()
    const good = await edgeToken()
    const rejected = async (
      headers: Record<string, string>,
      via?: "iroh" | "local" | "lan" | "direct",
    ) => {
      const res = await me(s, headers, via)
      expect(res.status).toBe(401)
      expect(res.headers.get("set-cookie")).toBeNull()
    }
    const edge = { "x-iroh-remote-id": EDGE_ID }
    // The edge without an identity is nobody.
    await rejected(edge)
    // Not the iroh listener (Caddy strips the header there too), or no proxy secret.
    await rejected({ ...edge, [EDGE_IDENTITY_HEADER]: good }, "local")
    await rejected({ ...edge, [EDGE_IDENTITY_HEADER]: good }, "lan")
    await rejected({ ...edge, [EDGE_IDENTITY_HEADER]: good, "x-agentbox-via": "iroh" }, "direct")
    // Another iroh id, even a paired phone, or no id at all.
    s.db
      .insert(schema.devices)
      .values({
        id: "phone",
        userId: s.auth.owner()?.id ?? "",
        name: "Phone",
        kind: "phone",
        irohId: PHONE_ID,
        createdAt: new Date(),
      })
      .run()
    const phone = await me(s, { "x-iroh-remote-id": PHONE_ID, [EDGE_IDENTITY_HEADER]: good })
    expect(phone.status).toBe(200) // the phone itself is a device...
    expect(phone.headers.get("set-cookie")).toBeNull() // ...but its edge header counts for nothing
    await rejected({ [EDGE_IDENTITY_HEADER]: good })
    // Bad tokens: foreign key, other box, expired, another user, a claim token, garbage.
    await rejected({
      ...edge,
      [EDGE_IDENTITY_HEADER]: await edgeToken({ privateKey: OTHER_KEY.privateKey }),
    })
    await rejected({ ...edge, [EDGE_IDENTITY_HEADER]: await edgeToken({ boxId: "box_2" }) })
    await rejected({
      ...edge,
      [EDGE_IDENTITY_HEADER]: await edgeToken({ at: Math.floor(Date.now() / 1000) - 120 }),
    })
    await rejected({ ...edge, [EDGE_IDENTITY_HEADER]: await edgeToken({ userId: "usr_2" }) })
    await rejected({ ...edge, [EDGE_IDENTITY_HEADER]: await claimToken() })
    await rejected({ ...edge, [EDGE_IDENTITY_HEADER]: "not.a.token" })
    // A revoked edge device.
    s.db
      .update(schema.devices)
      .set({ revokedAt: new Date() })
      .where(eq(schema.devices.irohId, EDGE_ID))
      .run()
    await rejected({ ...edge, [EDGE_IDENTITY_HEADER]: good })
  })

  test("a self-hosted box ignores the header", async () => {
    const s = await claimed()
    const selfHosted = await setup(null)
    // Same registry state, but no cloud.toml.
    await selfHosted.auth.createOwner({
      name: "Ada",
      email: "ada@example.org",
      externalId: "usr_1",
    })
    await selfHosted.devices.trustEdge(EDGE_ID, selfHosted.auth.owner()?.id ?? "")
    const res = await me(selfHosted, {
      "x-iroh-remote-id": EDGE_ID,
      [EDGE_IDENTITY_HEADER]: await edgeToken(),
    })
    expect(res.status).toBe(401)
    expect(s.auth.owner()).not.toBeNull()
  })

  test("the edge cannot turn itself into a paired device", async () => {
    const s = await claimed()
    // pairStart needs the gateway: open a window directly.
    s.db
      .insert(schema.pairings)
      .values({
        id: "w",
        codeHash: hashToken("ABCDEFGH"),
        kind: "phone",
        expiresAt: new Date(Date.now() + 60_000),
      })
      .run()
    expect(await s.devices.redeem("ABCDEFGH", EDGE_ID)).toBeNull()
  })
})

describe("cloud owner password", () => {
  test("a cloud owner may set a first password without a current one", async () => {
    const s = await claimed()
    const session = s.auth.createSession("ada@example.org")
    const res = await s.app.fetch(
      new Request("http://127.0.0.1:7777/api/rpc/auth/changePassword", {
        method: "POST",
        headers: {
          host: "127.0.0.1:7777",
          "content-type": "application/json",
          cookie: `agentbox_session=${session.token}`,
        },
        body: JSON.stringify({ json: { current: "", next: "correct horse battery" } }),
      }),
    )
    expect(res.status).toBe(200)
    expect(await s.auth.verifyPassword("correct horse battery")).toBe(true)
  })
})

describe("token files", () => {
  test("are stashed root-only, read back and deleted with cloud-init's copies", async () => {
    const claim = join(dir, "claim.jwt")
    const callback = join(dir, "callback.token")
    const copy = join(dir, "user-data.txt")
    const stash = join(dir, "secrets", "cloud-claim")
    await writeFile(claim, "x.y.z\n")
    await writeFile(callback, "cb\n")
    await writeFile(copy, "#cloud-config")
    await stashTokens(claim, callback, stash)
    expect(existsSync(claim) || existsSync(callback)).toBe(false)
    expect(readStash(stash)).toEqual({ claimToken: "x.y.z", callbackToken: "cb" })
    // A re-run finds the stash; the original files are gone.
    await stashTokens(claim, callback, stash)
    expect(readStash(stash)).toEqual({ claimToken: "x.y.z", callbackToken: "cb" })
    await clearTokens(stash, [copy])
    expect(readStash(stash)).toBeNull()
    expect(existsSync(copy)).toBe(false)
  })
})

describe("reporter", () => {
  const report = {
    box_id: BOX,
    version: "1.0.0",
    healthy: true,
    onboarding_complete: false,
    endpoint_id: EDGE_ID,
  }

  function fake(statuses: number[]) {
    let now = 1_000_000
    const state = { ...report }
    const calls: { body: string; auth: string | null; at: number }[] = []
    const fetch = (async (_url: string, init: RequestInit) => {
      calls.push({
        body: String(init.body),
        auth: new Headers(init.headers).get("authorization"),
        at: now,
      })
      const status = statuses.shift() ?? 200
      if (status === 0) throw new Error("connect failed")
      return new Response(null, { status })
    }) as typeof globalThis.fetch
    let token: string | null = "callback-secret"
    const reporter = new Reporter({
      url: CLOUD.callback.url,
      token: () => token,
      report: async () => ({ ...state }),
      fetch,
      now: () => now,
    })
    return {
      reporter,
      calls,
      state,
      advance: (ms: number) => {
        now += ms
      },
      setToken: (t: string | null) => {
        token = t
      },
    }
  }

  test("posts on start, on change and after the interval", async () => {
    const f = fake([])
    expect(await f.reporter.tick()).toBe(true)
    expect(f.calls[0]?.auth).toBe("Bearer callback-secret")
    expect(JSON.parse(f.calls[0]?.body ?? "")).toEqual(report)
    f.advance(30_000)
    expect(await f.reporter.tick()).toBe(false) // nothing changed
    f.state.onboarding_complete = true
    expect(await f.reporter.tick()).toBe(true)
    f.advance(299_000)
    expect(await f.reporter.tick()).toBe(false)
    f.advance(1_000)
    expect(await f.reporter.tick()).toBe(true) // REPORT_INTERVAL
    expect(f.calls).toHaveLength(3)
  })

  test("retries failures with backoff", async () => {
    const f = fake([0, 503, 200])
    expect(await f.reporter.tick()).toBe(false)
    expect(await f.reporter.tick()).toBe(false) // waits 30 s
    f.advance(30_000)
    expect(await f.reporter.tick()).toBe(false) // 503: waits 60 s
    f.advance(30_000)
    expect(await f.reporter.tick()).toBe(false)
    f.advance(30_000)
    expect(await f.reporter.tick()).toBe(true)
    expect(f.calls).toHaveLength(3)
  })

  test("stays quiet until the box has a callback token", async () => {
    const f = fake([])
    f.setToken(null)
    expect(await f.reporter.tick()).toBe(false)
    expect(f.calls).toHaveLength(0)
  })
})
