import { describe, expect, test } from "bun:test"
import { tmpdir } from "node:os"
import { buildCloudInit } from "../src/provider/cloud-init"
import { HetznerProvider } from "../src/provider/hetzner"
import { ProxmoxProvider } from "../src/provider/proxmox"
import { NoCapacityError } from "../src/provider/types"

const base = {
  boxId: "box_abc123",
  name: "studio",
  appUrl: "https://app.test.example",
  claimToken: "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ1In0.c2ln",
  claimPublicKey: "PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg",
  callbackToken: "cb-token_123",
  edgeEndpointId: "",
  edgePublicKey: "",
  planForAce: false,
  template: null,
}

describe("cloud-init", () => {
  test("writes cloud.toml and the claim token, then runs agentbox up", () => {
    const out = buildCloudInit(base)
    expect(out.startsWith("#cloud-config\n")).toBe(true)
    expect(out).toContain('hostname: "studio"\n')
    expect(out).toContain("  - path: /etc/agentbox/cloud.toml")
    expect(out).toContain('      box_id = "box_abc123"')
    expect(out).toContain("      auto_update = true")
    expect(out).toContain('      public_key = "PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg"')
    expect(out).toContain('      url = "https://app.test.example/api/box/callback"')
    expect(out).toContain('      token = "cb-token_123"')
    expect(out).toContain(`    content: "${base.claimToken}"`)
    expect(out).toContain("  - [agentbox, up, --claim-token, /run/agentbox/claim.jwt]")
    expect(out).not.toContain("--trusted-device")
    expect(out).toContain('"step":"%s"')
    expect(out).toContain("rm -f /run/agentbox/claim.jwt")
  })
  test("adds the trusted edge device when known", () => {
    const out = buildCloudInit({ ...base, edgeEndpointId: "abcdef0123", edgePublicKey: "edgekey" })
    expect(out).toContain("--trusted-device, abcdef0123]")
    expect(out).toContain('endpoint_id = "abcdef0123"')
  })
  test("refuses values that could break out of TOML or YAML", () => {
    expect(() => buildCloudInit({ ...base, callbackToken: 'x"\n[evil]' })).toThrow()
    expect(() => buildCloudInit({ ...base, boxId: "a b" })).toThrow()
  })
})

describe("install progress", () => {
  /** Runs the script's own pipeline over a log, like the box does. */
  async function latestStep(log: string) {
    const doc = Bun.YAML.parse(buildCloudInit(base)) as {
      write_files: { path: string; content: string }[]
    }
    const script = doc.write_files.find((f) => f.path.endsWith("progress.sh"))?.content ?? ""
    const pipeline = script.match(/step=\$\(([\s\S]*?)\)\n(.*)\n/)
    const file = `${tmpdir()}/cloud-init-${crypto.randomUUID()}.log`
    await Bun.write(file, log)
    const command = `step=$(${pipeline?.[1]?.replace("/var/log/cloud-init-output.log", file)})\n${pipeline?.[2]}\nprintf %s "$step"`
    const run = Bun.spawnSync(["sh", "-c", command], {
      env: { PATH: process.env.PATH ?? "", LANG: "C" },
    })
    return run.stdout.toString()
  }

  test("reads the lines `agentbox up` really prints", async () => {
    const up = await Bun.file(new URL("../../agentbox/src/host/up.ts", import.meta.url)).text()
    const glyph = up.match(/write\(`\\r {2}\$\{pc\.dim\("(.)"\)\} \$\{label\}/)?.[1]
    expect(glyph).toBeTruthy()
    // Steps run side by side: once one ends, `up` names another that still runs.
    const log = `boot\n\r  ${glyph} Ace\r  ${glyph} Google Chrome\r  ✔ Google Chrome done (30s)\n`
    expect(await latestStep(log)).toBe("Google Chrome")
    expect(await latestStep(`${log}\r  ${glyph} Ace`)).toBe("Ace")
  })

  test("says that the installer downloads before `agentbox up` runs", async () => {
    expect(await latestStep("Cloud-init v. 24.1 running\n")).toBe("Downloading Agentbox")
  })

  test("never shows a broken download as an installer", () => {
    const out = buildCloudInit(base)
    expect(out).toContain("--retry 5 --retry-all-errors -o /run/agentbox/install.sh")
    expect(out).not.toContain("| sh")
  })
})

describe("HetznerProvider", () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const http = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith("/servers") && init?.method === "POST")
      return Response.json(
        { server: { id: 42, status: "initializing", labels: {} } },
        { status: 201 },
      )
    if (String(url).includes("/servers/404"))
      return Response.json({ error: { code: "not_found" } }, { status: 404 })
    if (String(url).includes("label_selector"))
      return Response.json({
        servers: [{ id: 7, status: "running", labels: { "agentbox-box-id": "box_x" } }],
        meta: { pagination: { next_page: null } },
      })
    return Response.json({ action: {} })
  }
  const p = new HetznerProvider("hc-test-token", http)

  test("creates servers with labels, type mapping and user data", async () => {
    const server = await p.create({
      boxId: "box_x",
      name: "demo",
      location: "nbg1",
      size: "standard",
      userData: "#cloud-config",
    })
    expect(server).toEqual({ id: "42", status: "initializing", labels: {}, backups: false })
    const body = JSON.parse(String(calls[0]?.init?.body))
    expect(body).toMatchObject({
      server_type: "cx33",
      location: "nbg1",
      user_data: "#cloud-config",
      labels: { "agentbox-role": "box", "agentbox-box-id": "box_x" },
    })
    expect(body.name).toMatch(/^ab-demo-[0-9a-f]{6}$/)
    expect((calls[0]?.init?.headers as Record<string, string> | undefined)?.authorization).toBe(
      "Bearer hc-test-token",
    )
  })
  test("get returns null for a missing server, list filters by label", async () => {
    expect(await p.get("404")).toBeNull()
    const list = await p.listByLabel({ "agentbox-role": "box" })
    expect(list[0]?.id).toBe("7")
    expect(calls.at(-1)?.url).toContain("label_selector=agentbox-role%3Dbox")
  })
  test("backups: turned on per server, listed by server, restored by a rebuild", async () => {
    const requests: string[] = []
    const h = new HetznerProvider("t", async (url, init) => {
      requests.push(`${init?.method} ${String(url).split("/v1")[1]} ${init?.body ?? ""}`.trim())
      return Response.json({ images: [{ id: 9, created: "2026-12-20T03:00:00+00:00" }] })
    })
    await h.enableBackups("42")
    expect(await h.listBackups("42")).toEqual([{ id: "9", createdAt: Date.UTC(2026, 11, 20, 3) }])
    await h.restore("42", "9")
    expect(requests).toEqual([
      "POST /servers/42/actions/enable_backup",
      "GET /images?type=backup&status=available&sort=created:desc&bound_to=42",
      'POST /servers/42/actions/rebuild {"image":9}',
    ])
    expect(h.hasBackups).toBe(true)
    expect(new ProxmoxProvider("t").hasBackups).toBe(false)
  })
  test("a 404 that is not the API's own answer is an error, not a missing server", async () => {
    const proxy = new HetznerProvider("t", async () => new Response("no route", { status: 404 }))
    expect(proxy.get("1")).rejects.toThrow("404")
  })
  test("environments sharing one account only see their own servers", async () => {
    const staging = new HetznerProvider("t", http, undefined, "staging.test.example")
    await staging.listByLabel({ "agentbox-role": "box" })
    expect(decodeURIComponent(calls.at(-1)?.url ?? "")).toContain(
      "label_selector=agentbox-role=box,agentbox-env=staging.test.example",
    )
    const input = {
      boxId: "b",
      name: "n",
      location: "nbg1",
      size: "standard",
      userData: "",
    } as const
    await staging.create(input)
    expect(JSON.parse(String(calls.at(-1)?.init?.body)).labels).toMatchObject({
      "agentbox-env": "staging.test.example",
    })
  })
  test("Hetzner has room only where the server type can be ordered", async () => {
    const urls: string[] = []
    const h = new HetznerProvider("t", async (url) => {
      urls.push(String(url))
      const locations = [
        { name: "nbg1", available: false },
        { name: "hel1", available: true },
      ]
      return Response.json({ server_types: [{ locations }] })
    })
    expect(await h.freePlaces("standard", "hel1")).toBe(Number.POSITIVE_INFINITY)
    expect(await h.freePlaces("standard", "nbg1")).toBe(0)
    expect(await h.freePlaces("standard", "fsn1")).toBe(0)
    expect(urls[0]).toEndWith("/server_types?name=cx33")
  })
  test("a sold out server type waits instead of failing", async () => {
    const soldOut = new HetznerProvider("t", async () =>
      Response.json({ error: { code: "resource_unavailable" } }, { status: 412 }),
    )
    const input = {
      boxId: "b",
      name: "n",
      location: "hel1",
      size: "standard",
      userData: "",
    } as const
    expect(soldOut.create(input)).rejects.toBeInstanceOf(NoCapacityError)
  })
  test("a box runner from before `free` still answers", async () => {
    for (const [body, free] of [
      [{ available: true }, 1],
      [{ available: false }, 0],
      [{ free: 3, available: true }, 3],
    ] as const) {
      const runner = new ProxmoxProvider(
        "t",
        async () => Response.json(body),
        "https://runner.test/v1",
      )
      expect(await runner.freePlaces()).toBe(free)
    }
  })
  test("errors never contain the token", async () => {
    const failing = new HetznerProvider("hc-secret", async () =>
      Response.json({ error: { code: "forbidden" } }, { status: 403 }),
    )
    const err = await failing.start("1").catch((e: Error) => e)
    expect(String(err)).toContain("403")
    expect(String(err)).not.toContain("hc-secret")
  })
})
