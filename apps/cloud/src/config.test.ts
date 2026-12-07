import { describe, expect, test } from "bun:test"
import { loadConfig, missingFor } from "./config"
import { createLog } from "./log"

const prod = {
  AGENTBOX_ENV: "prod",
  APP_URL: "https://app.agentbox.example",
  BOX_DOMAIN: "box.agentbox.example",
  PORT: "8080",
  DATABASE_HOST: "db.internal",
  DATABASE_PORT: "5432",
  DATABASE_NAME: "agentbox",
  DATABASE_USER: "agentbox",
  DATABASE_PASSWORD: "p@ss/word",
  HCLOUD_BOX_LABELS: '{"agentbox-role":"box"}',
  HCLOUD_DEFAULT_SIZES: "cx33, cpx32",
  HCLOUD_FIREWALL_ID: "38",
}

describe("config", () => {
  test("reads the variables the control-plane module sets", () => {
    const c = loadConfig(prod)
    expect(c.dev).toBe(false)
    expect(c.provider).toBe("hetzner")
    expect(c.database).toBe(
      "postgres://agentbox:p%40ss%2Fword@db.internal:5432/agentbox?sslmode=require",
    )
    expect(c.hcloud).toMatchObject({
      firewallId: "38",
      labels: { "agentbox-role": "box" },
      serverTypes: ["cx33", "cpx32"],
    })
  })

  test("SSM placeholders count as missing, per role", () => {
    const c = loadConfig({ ...prod, CLAIM_SIGNING_KEY: "unset", BOX_CALLBACK_SECRET: "s" })
    expect(c.secrets.claimSigningKey).toBeUndefined()
    expect(missingFor("api", c)).toEqual([
      "SESSION_SECRET",
      "MAIL_FROM",
      "STRIPE_SECRET_KEY",
      "STRIPE_PRICE_STANDARD",
      "STRIPE_WEBHOOK_SECRET",
    ])
    expect(missingFor("worker", c)).toEqual([
      "CLAIM_SIGNING_KEY",
      "EDGE_SIGNING_KEY",
      "EDGE_ENDPOINT_ID",
      "HCLOUD_TOKEN",
      "STRIPE_SECRET_KEY",
      "STRIPE_PRICE_STANDARD",
    ])
    const billing = {
      SESSION_SECRET: "s",
      MAIL_FROM: "Agentbox <hello@agentbox.example>",
      STRIPE_SECRET_KEY: "sk_test_x",
      STRIPE_WEBHOOK_SECRET: "whsec_x",
      STRIPE_PRICE_STANDARD: "price_x",
    }
    expect(
      missingFor("api", loadConfig({ ...prod, ...billing, BOX_CALLBACK_SECRET: "s" })),
    ).toEqual([])
    expect(missingFor("edge", c)).toEqual(["EDGE_SIGNING_KEY", "EDGE_IROH_KEY"])
    expect(missingFor("api", loadConfig({ ...prod, DATABASE_HOST: "" }))).toContain("DATABASE_HOST")
  })

  test("development defaults to PGlite and the fake provider", () => {
    expect(() => loadConfig({})).toThrow("AGENTBOX_ENV")
    const c = loadConfig({ AGENTBOX_ENV: "dev" })
    expect(c.dev).toBe(true)
    expect(c.database).toEqual({ pglite: undefined })
    expect(c.provider).toBe("fake")
  })
})

describe("log", () => {
  test("JSON lines with a level, secrets redacted", () => {
    const lines: string[] = []
    const log = createLog({ role: "worker" }, { write: (l) => lines.push(l) })
    log.error("box.failed", { box_id: "box_1", callback_token: "abc", error: new Error("boom") })
    log.debug("hidden")
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      level: "error",
      role: "worker",
      event: "box.failed",
      box_id: "box_1",
      callback_token: "[redacted]",
      error: "boom",
    })
  })
})
