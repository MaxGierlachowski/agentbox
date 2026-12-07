// `GET /api/edge/authorize?box=<slug>&next=<path>`: the api half of the edge login hop. The cloud
// session stays on app.<domain>; the box's host gets only a 60 s single-use code for its edge.
import { boxes, customers } from "@workspace/cloud-db"
import { and, eq, ne } from "drizzle-orm"
import type { Context } from "hono"
import { getCookie } from "hono/cookie"
import type { Deps } from "../deps"
import { EDGE_CALLBACK_PATH, mintCode, SLUG, safeNext } from "../edge/login"
import { page } from "../edge/pages"
import { SESSION_COOKIE, userForSession } from "./session"

/** The panel's sign-in page; it returns to `next` (a path on app.<domain>) afterwards. */
export const SIGN_IN_PATH = "/sign-in/"

export async function authorizeEdge(d: Deps, c: Context) {
  const slug = c.req.query("box") ?? ""
  const next = safeNext(c.req.query("next"))
  const appUrl = d.config.appUrl
  if (!SLUG.test(slug) || !next)
    return page({ status: 400, title: "Bad link", text: "This link is not valid.", appUrl })

  const user = await userForSession(d, getCookie(c, SESSION_COOKIE))
  if (!user) {
    const url = new URL(c.req.url)
    const back = `${url.pathname}${url.search}`
    return c.redirect(`${SIGN_IN_PATH}?next=${encodeURIComponent(back)}`, 302)
  }

  const [box] = await d.db
    .select({ id: boxes.id })
    .from(boxes)
    .innerJoin(customers, eq(customers.id, boxes.customerId))
    .where(and(eq(boxes.slug, slug), eq(customers.userId, user.id), ne(boxes.state, "deleted")))
  if (!box) {
    d.log.warn("edge.authorize_denied", { user_id: user.id })
    return page({
      status: 404,
      title: "No such box",
      text: "This box does not belong to your account.",
      appUrl,
    })
  }

  const code = d.ids.secret()
  await mintCode(d.db, d.clock.now(), code, box.id, user.id)
  const to = new URL(`https://${slug}.${d.config.boxDomain}${EDGE_CALLBACK_PATH}`)
  to.searchParams.set("code", code)
  to.searchParams.set("next", next)
  return new Response(null, {
    status: 302,
    headers: { location: to.href, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  })
}
