import { irohBox } from "./box"
import { type Config, loadConfig } from "./config"
import { createService, MAX_BODY } from "./service"

function config(): Config {
  try {
    return loadConfig(process.env)
  } catch (err) {
    console.error(`The settings are not complete:\n${(err as Error).message}`)
    process.exit(1)
  }
}

const cfg = config()
const askBox = irohBox(cfg)
const service = createService(cfg, askBox)
Bun.serve({
  port: cfg.PORT,
  // Longer than both tries to reach the box.
  idleTimeout: 30,
  maxRequestBodySize: MAX_BODY,
  fetch: (req, server) => service(req, server.requestIP(req)?.address ?? ""),
})
console.log(`sign-in service on :${cfg.PORT}`)

// Whoever sets it up sees at once whether the key and the ID are right.
askBox("/.well-known/agentbox")
  .then(async (res) => {
    if (!res.ok) throw new Error(`it said ${res.status}`)
    console.log(`connected to the box "${(await res.json()).name}"`)
  })
  .catch((err) =>
    console.warn(
      `The box does not answer (${err.message}). Is it running, and are BOX_ID and BOX_KEY its current ones?`,
    ),
  )
