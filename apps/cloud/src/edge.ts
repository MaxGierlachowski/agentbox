// The edge role (C5) proxies *.box.<domain> into boxes over iroh. Until it lands it only answers
// the load balancer's health check.
import { Hono } from "hono"

export function createEdge() {
  const app = new Hono()
  app.get("/healthz", (c) => c.text("ok"))
  app.all("*", (c) => c.text("The edge is not available yet.", 503))
  return app
}
