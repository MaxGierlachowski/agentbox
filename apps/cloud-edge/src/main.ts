import { createEdge } from "./app"
import { irohBoxes } from "./boxes"
import { loadConfig } from "./config"
import { deriveKeys } from "./keys"

const cfg = loadConfig(process.env)
const keys = deriveKeys(cfg.EDGE_SECRET)
const edge = createEdge(cfg, keys, irohBoxes(keys))

// No idle timeout: boxes stream events for hours.
Bun.serve({
  port: cfg.PORT,
  idleTimeout: 0,
  // Owners bring back whole downloads; the body streams through and never sits in memory.
  maxRequestBodySize: 50 * 1024 ** 3,
  ...edge,
})
console.log(`cloud-edge on :${cfg.PORT} for *.${cfg.BOX_DOMAIN}, EDGE_PUBLIC_KEY=${keys.publicKey}`)
