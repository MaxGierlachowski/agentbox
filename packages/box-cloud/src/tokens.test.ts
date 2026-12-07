import { describe, expect, test } from "bun:test"
import { parseCloudToml, renderCloudToml, renderUserData } from "./cloud"
import { generateKeyPair, publicKeyOf } from "./jwt"
import { issueClaimToken, issueEdgeIdentity, verifyClaimToken, verifyEdgeIdentity } from "./tokens"

const T = 1_800_000_000
const who = { boxId: "box_1", userId: "usr_1", email: "ada@example.org" }

describe("tokens", async () => {
  const cp = await generateKeyPair()
  const edge = await generateKeyPair()

  test("the public key derives from the private key", async () => {
    expect(await publicKeyOf(cp.privateKey)).toBe(cp.publicKey)
  })

  test("a claim token verifies for its box only", async () => {
    const token = await issueClaimToken({
      ...who,
      jti: "j".repeat(16),
      privateKey: cp.privateKey,
      at: T,
    })
    const claims = await verifyClaimToken(token, {
      boxId: "box_1",
      publicKeys: [cp.publicKey],
      at: T + 60,
    })
    expect(claims).toMatchObject({ sub: "usr_1", email: "ada@example.org", jti: "j".repeat(16) })
    await expect(
      verifyClaimToken(token, { boxId: "box_2", publicKeys: [cp.publicKey], at: T }),
    ).rejects.toThrow("another box")
    await expect(
      verifyClaimToken(token, { boxId: "box_1", publicKeys: [edge.publicKey], at: T }),
    ).rejects.toThrow("signature")
    await expect(
      verifyClaimToken(token, { boxId: "box_1", publicKeys: [cp.publicKey], at: T + 86_400 }),
    ).rejects.toThrow("expired")
  })

  test("an edge identity lives 60 s and is not a claim token", async () => {
    const token = await issueEdgeIdentity({ ...who, privateKey: edge.privateKey, at: T })
    // Rotation: the new key first, the old one still accepted.
    const keys = [cp.publicKey, edge.publicKey]
    expect(
      (await verifyEdgeIdentity(token, { boxId: "box_1", publicKeys: keys, at: T + 59 })).sub,
    ).toBe("usr_1")
    await expect(
      verifyEdgeIdentity(token, { boxId: "box_1", publicKeys: keys, at: T + 60 }),
    ).rejects.toThrow("expired")
    await expect(
      verifyClaimToken(token, { boxId: "box_1", publicKeys: keys, at: T }),
    ).rejects.toThrow()
  })

  test("a tampered token fails", async () => {
    const token = await issueEdgeIdentity({ ...who, privateKey: edge.privateKey, at: T })
    const [h, , s] = token.split(".")
    const body = Buffer.from(JSON.stringify({ ...who, sub: "usr_2" })).toString("base64url")
    await expect(
      verifyEdgeIdentity(`${h}.${body}.${s}`, {
        boxId: "box_1",
        publicKeys: [edge.publicKey],
        at: T,
      }),
    ).rejects.toThrow("signature")
  })
})

describe("cloud config", () => {
  const config = {
    cloud: { enabled: true, box_id: "box_1", claim_public_keys: ["a"] },
    edge: { endpoint_id: "e1", public_keys: ["b", "c"] },
    callback: { url: "https://app.example.org/api/box/callback" },
  }

  test("cloud.toml round-trips", () => {
    expect(parseCloudToml(renderCloudToml(config))).toEqual(config)
  })

  test("user data writes the files and runs agentbox up", () => {
    const data = renderUserData({ config, claimToken: "x.y.z", callbackToken: "tok" })
    expect(data.startsWith("#cloud-config\n")).toBe(true)
    expect(data).toContain("path: /run/agentbox/claim.jwt")
    expect(data).toContain("agentbox up --claim-token /run/agentbox/claim.jwt --trusted-device e1")
    const plain = renderUserData({
      config,
      claimToken: "x.y.z",
      callbackToken: "tok",
      installUrl: "https://x/install.sh",
    })
    expect(plain).toContain('curl -fsSL \\"https://x/install.sh\\" | AGENTBOX_UP=0 sh')
  })
})
