// `bun run dev`: api and worker in one process on PGlite with the fake provider. Fake servers
// "boot" in a few seconds and then report like a real box would, so boxes reach ready.
import { handleReport } from "./boxes/callback"
import { callbackToken } from "./boxes/provision"
import type { Deps } from "./deps"
import { errorMessage } from "./log"
import type { FakeProvider } from "./provider/fake"
import { BOX_ID_LABEL } from "./provider/provider"

export function simulateBoxes(d: Deps, fake: FakeProvider, signal: AbortSignal, everyMs = 3_000) {
  const timer = setInterval(async () => {
    const secret = d.keys.callbackSecret
    if (!secret) return
    for (const s of await fake.list({})) {
      const boxId = s.labels[BOX_ID_LABEL]
      if (!boxId || s.status !== "running") continue
      await handleReport(d, callbackToken(boxId, secret), {
        box_id: boxId,
        version: "0.0.0-dev",
        healthy: true,
        onboarding_complete: false,
        endpoint_id: `dev-endpoint-${s.id}`,
      }).catch((err) =>
        d.log.warn("dev.report_failed", { box_id: boxId, error: errorMessage(err) }),
      )
    }
  }, everyMs)
  signal.addEventListener("abort", () => clearInterval(timer))
}
