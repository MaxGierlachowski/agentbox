import {
  BrowserSignIn,
  BrowserSignInFinish,
  DeviceSignIn,
  type SignInRefusal,
  type SignInServer,
} from "@workspace/cloud-contract"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { cors } from "hono/cors"
import type { z } from "zod"
import { OidcError } from "../auth/oidc"
import { clientIp, type HonoEnv } from "../lib/http"
import { finishBrowserSignIn, startBrowserSignIn } from "./browser"
import { Refused, signedIn, signInWithPassword } from "./service"

const PATHS = [
  "/.well-known/agentbox",
  "/api/signin",
  "/api/signin/start",
  "/api/signin/finish",
] as const

/**
 * Signing in to the apps (packages/cloud-contract/src/signin.ts). Never a 401 or 403, on those the apps
 * sign the device out, and never a body in a log.
 */
export function signInRoutes() {
  const app = new Hono<HonoEnv>()
  for (const path of PATHS) {
    app.use(
      path,
      cors({
        origin: "*",
        allowMethods: ["GET", "POST"],
        allowHeaders: ["content-type"],
        exposeHeaders: ["Retry-After"],
        maxAge: 86_400,
      }),
      bodyLimit({ maxSize: 8 * 1024 }),
    )
  }

  app.get("/.well-known/agentbox", (c) =>
    c.json({ v: 1, kind: "cloud", name: "Agentbox Cloud" } satisfies SignInServer),
  )

  app.post("/api/signin", (c) =>
    answer(c, DeviceSignIn, async (input) => {
      const ctx = c.get("ctx")
      const user = await signInWithPassword(ctx, clientIp(c), input)
      return c.json(await signedIn(ctx, user, input.device))
    }),
  )
  app.post("/api/signin/start", (c) =>
    answer(c, BrowserSignIn, async (input) =>
      c.json(await startBrowserSignIn(c.get("ctx"), clientIp(c), input)),
    ),
  )
  app.post("/api/signin/finish", (c) =>
    answer(c, BrowserSignInFinish, async (input) => {
      const done = await finishBrowserSignIn(c.get("ctx"), input)
      return done ? c.json(done) : c.json({ pending: true }, 202)
    }),
  )
  return app
}

async function answer<T extends z.ZodType>(
  c: Context<HonoEnv>,
  schema: T,
  run: (input: z.infer<T>) => Promise<Response>,
): Promise<Response> {
  const input = schema.safeParse(await c.req.json().catch(() => null))
  if (!input.success) return c.json({ error: "Invalid request." }, 400)
  try {
    return await run(input.data)
  } catch (err) {
    if (err instanceof Refused) {
      if (err.retryAfter) c.header("Retry-After", String(err.retryAfter))
      const { message: error, reason } = err
      return c.json({ error, reason } satisfies SignInRefusal, err.status)
    }
    if (!(err instanceof OidcError)) throw err
    console.error("logto error", err.message)
    return c.json({ error: "The sign in service is unavailable right now. Try again." }, 502)
  }
}
