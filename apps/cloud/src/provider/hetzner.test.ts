// Request and response shapes from the Hetzner Cloud API reference (docs.hetzner.cloud, Servers).
import { describe, expect, test } from "bun:test"
import { HetznerProvider } from "./hetzner"
import { ProviderError } from "./provider"

interface Call {
  method: string
  url: URL
  headers: Headers
  body: unknown
}

function fakeFetch(responses: { status: number; body: unknown }[]) {
  const calls: Call[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    const next = responses.shift()
    if (!next) throw new Error("unexpected request")
    return new Response(JSON.stringify(next.body), {
      status: next.status,
      headers: { "content-type": "application/json" },
    })
  }) as typeof globalThis.fetch
  return { calls, fetch }
}

const server = (id: number, status = "initializing", labels: Record<string, string> = {}) => ({
  id,
  name: `box-s${id}`,
  status,
  created: "2026-12-07T10:00:00+00:00",
  labels,
  public_net: {
    ipv4: { id: 1, ip: "203.0.113.7", blocked: false, dns_ptr: "static.example" },
    ipv6: { id: 2, ip: "2001:db8::/64", blocked: false, dns_ptr: [] },
    floating_ips: [],
    firewalls: [{ id: 38, status: "applied" }],
  },
  server_type: { id: 114, name: "cx33", cores: 4, memory: 8, disk: 80 },
  datacenter: { id: 1, name: "fsn1-dc14", location: { id: 1, name: "fsn1" } },
  image: { id: 161547269, type: "system", name: "ubuntu-24.04" },
})

const action = (command: string) => ({
  action: {
    id: 13,
    command,
    status: "running",
    progress: 0,
    started: "2026-12-07T10:00:00+00:00",
    finished: null,
    resources: [{ id: 42, type: "server" }],
    error: null,
  },
})

const apiError = (code: string, message: string) => ({ error: { code, message, details: {} } })

const input = {
  name: "box-slug1",
  serverTypes: ["cx33", "cpx32"],
  location: "fsn1",
  image: "ubuntu-24.04",
  labels: { "agentbox-role": "box", "agentbox-box-id": "box_1" },
  userData: "#cloud-config\n",
}

describe("HetznerProvider", () => {
  test("create posts the documented body with labels, user data and the firewall", async () => {
    const { calls, fetch } = fakeFetch([
      {
        status: 201,
        body: {
          server: server(42, "initializing", input.labels),
          ...action("create_server"),
          next_actions: [action("start_server").action],
          root_password: null,
        },
      },
    ])
    const p = new HetznerProvider({ token: "tok", firewallId: "38", fetch })
    const s = await p.create(input)
    expect(s).toEqual({
      id: "42",
      name: "box-s42",
      status: "initializing",
      labels: input.labels,
      ipv4: "203.0.113.7",
      createdAt: new Date("2026-12-07T10:00:00Z"),
    })
    const [call] = calls
    expect(call?.method).toBe("POST")
    expect(call?.url.href).toBe("https://api.hetzner.cloud/v1/servers")
    expect(call?.headers.get("authorization")).toBe("Bearer tok")
    expect(call?.headers.get("content-type")).toBe("application/json")
    expect(call?.body).toEqual({
      name: "box-slug1",
      server_type: "cx33",
      location: "fsn1",
      image: "ubuntu-24.04",
      labels: input.labels,
      user_data: "#cloud-config\n",
      start_after_create: true,
      public_net: { enable_ipv4: true, enable_ipv6: true },
      firewalls: [{ firewall: 38 }],
    })
  })

  test("create falls through to the next server type when one is unavailable", async () => {
    const { calls, fetch } = fakeFetch([
      { status: 412, body: apiError("resource_unavailable", "server type unavailable") },
      { status: 201, body: { server: server(43), ...action("create_server") } },
    ])
    const s = await new HetznerProvider({ token: "t", fetch }).create(input)
    expect(s.id).toBe("43")
    expect(calls.map((c) => (c.body as { server_type: string }).server_type)).toEqual([
      "cx33",
      "cpx32",
    ])
    expect(calls[0]?.body).not.toHaveProperty("firewalls")
  })

  test("other errors surface with Hetzner's code", async () => {
    const { calls, fetch } = fakeFetch([
      { status: 429, body: apiError("rate_limit_exceeded", "limit of 3600 requests per hour") },
    ])
    const err = await new HetznerProvider({ token: "t", fetch }).create(input).catch((e) => e)
    expect(err).toBeInstanceOf(ProviderError)
    expect(err).toMatchObject({ code: "rate_limit_exceeded", status: 429 })
    expect(calls).toHaveLength(1)
  })

  test("get maps not_found to null", async () => {
    const { calls, fetch } = fakeFetch([
      { status: 200, body: { server: server(42, "running") } },
      { status: 404, body: apiError("not_found", "server with ID '7' not found") },
    ])
    const p = new HetznerProvider({ token: "t", fetch })
    expect((await p.get("42"))?.status).toBe("running")
    expect(await p.get("7")).toBeNull()
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      "GET /v1/servers/42",
      "GET /v1/servers/7",
    ])
  })

  test("list follows pagination with a label selector", async () => {
    const page = (servers: unknown[], p: number, next: number | null) => ({
      servers,
      meta: {
        pagination: {
          page: p,
          per_page: 50,
          previous_page: p > 1 ? p - 1 : null,
          next_page: next,
          last_page: 2,
          total_entries: 3,
        },
      },
    })
    const { calls, fetch } = fakeFetch([
      { status: 200, body: page([server(1), server(2)], 1, 2) },
      { status: 200, body: page([server(3)], 2, null) },
    ])
    const list = await new HetznerProvider({ token: "t", fetch }).list({
      "agentbox-role": "box",
      "agentbox-box-id": "box_1",
    })
    expect(list.map((s) => s.id)).toEqual(["1", "2", "3"])
    expect(calls[0]?.url.searchParams.get("label_selector")).toBe(
      "agentbox-role=box,agentbox-box-id=box_1",
    )
    expect(calls.map((c) => c.url.searchParams.get("page"))).toEqual(["1", "2"])
  })

  test("power actions and an idempotent delete", async () => {
    const { calls, fetch } = fakeFetch([
      { status: 201, body: action("start_server") },
      { status: 201, body: action("shutdown_server") },
      { status: 200, body: action("delete_server") },
      { status: 404, body: apiError("not_found", "server not found") },
    ])
    const p = new HetznerProvider({ token: "t", fetch })
    await p.powerOn("42")
    await p.powerOff("42")
    await p.delete("42")
    await p.delete("42")
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      "POST /v1/servers/42/actions/poweron",
      "POST /v1/servers/42/actions/shutdown",
      "DELETE /v1/servers/42",
      "DELETE /v1/servers/42",
    ])
    expect(calls[0]?.body).toBeUndefined()
  })
})

test("usage averages the cpu and outbound bandwidth series of the window", async () => {
  const series = (values: number[]) => ({
    values: values.map((v, i) => [1_700_000_000 + i * 60, String(v)]),
  })
  const { calls, fetch } = fakeFetch([
    {
      status: 200,
      body: {
        metrics: {
          start: "2026-12-07T09:00:00Z",
          end: "2026-12-07T10:00:00Z",
          step: 60,
          time_series: {
            cpu: series([350, 390]),
            "network.0.bandwidth.in": series([1, 1]),
            "network.0.bandwidth.out": series([1000, 3000]),
          },
        },
      },
    },
    { status: 200, body: { metrics: { time_series: {} } } },
  ])
  const p = new HetznerProvider({ token: "t", fetch })
  expect(await p.usage("42", 3600)).toEqual({ cpu: 370, egressBytesPerSecond: 2000 })
  expect(calls[0]?.url.pathname).toBe("/v1/servers/42/metrics")
  expect(calls[0]?.url.searchParams.get("type")).toBe("cpu,network")
  expect(await p.usage("42", 3600)).toBeNull()
})
