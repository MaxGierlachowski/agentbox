import type { ExecutionContext, ScheduledController } from "@cloudflare/workers-types"
import { createApp } from "./app"
import { tick } from "./boxes/reconcile"
import { createCtx } from "./ctx"
import type { Env } from "./env"

const app = createApp()

/** Ticks per cron run while boxes are moving, so a box is ready within about a minute. */
const TICKS_PER_RUN = 5
const TICK_SPACING_MS = 10_000

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),

  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext) {
    const ctx = createCtx(env)
    for (let i = 0; i < TICKS_PER_RUN; i++) {
      const { busy } = await tick(ctx)
      if (!busy || i === TICKS_PER_RUN - 1) break
      await new Promise((resolve) => setTimeout(resolve, TICK_SPACING_MS))
    }
  },
}
