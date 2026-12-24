import { describe, expect, test } from "bun:test"
import { buildCloudInit } from "../src/provider/cloud-init"
import { HetznerProvider } from "../src/provider/hetzner"

const base = {
  boxId: "box_abc123",
  name: "studio",
  appUrl: "https://app.test.example",
  claimToken: "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ1In0.c2ln",
  claimPublicKey: "PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg",
  callbackToken: "cb-token_123",
  edgeEndpointId: "",
  edgePublicKey: "",
}

describe("cloud-init", () => {
  test("writes cloud.toml and the claim token, then runs agentbox up", () => {
    const out = buildCloudInit(base)
    expect(out.startsWith("#cloud-config\n")).toBe(true)
    expect(out).toContain('hostname: "studio"\n')
    expect(out).toContain("  - path: /etc/agentbox/cloud.toml")
    expect(out).toContain('      box_id = "box_abc123"')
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
    expect(server).toEqual({ id: "42", status: "initializing", labels: {} })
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
  test("errors never contain the token", async () => {
    const failing = new HetznerProvider("hc-secret", async () =>
      Response.json({ error: { code: "forbidden" } }, { status: 403 }),
    )
    const err = await failing.start("1").catch((e: Error) => e)
    expect(String(err)).toContain("403")
    expect(String(err)).not.toContain("hc-secret")
  })
})
