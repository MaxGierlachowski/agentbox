// The few pages the edge (and the authorize hop) answers itself instead of a box.

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  )

export interface Page {
  status: number
  title: string
  text: string
  /** Panel URL for the "Go to your boxes" link. */
  appUrl: string
  /** Reload after this many seconds (a box that is starting). */
  refresh?: number
}

export function page(p: Page) {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${p.refresh ? `<meta http-equiv="refresh" content="${p.refresh}">` : ""}<title>${esc(p.title)} · agentbox</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;color:#18181b}
main{max-width:28rem;padding:2rem;text-align:center}h1{font-size:1.25rem;margin:0 0 .5rem}p{color:#52525b;margin:0 0 1.5rem}
a{color:#18181b;font-weight:500}@media(prefers-color-scheme:dark){body{background:#09090b;color:#fafafa}p{color:#a1a1aa}a{color:#fafafa}}</style>
</head><body><main><h1>${esc(p.title)}</h1><p>${esc(p.text)}</p><a href="${esc(p.appUrl)}/">Go to your boxes</a></main></body></html>`
  return new Response(html, {
    status: p.status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  })
}

export const notFoundPage = (appUrl: string) =>
  page({
    status: 404,
    title: "No box here",
    text: "This address does not belong to a box, or the box was deleted.",
    appUrl,
  })

/** What a box that is not `ready` shows instead. */
export function statePage(state: string, appUrl: string) {
  switch (state) {
    case "stopped":
      return page({
        status: 503,
        title: "Your box is stopped",
        text: "Start it from your boxes, then open it again.",
        appUrl,
      })
    case "failed":
      return page({
        status: 503,
        title: "Your box could not start",
        text: "We are looking into it. You can see its status with your boxes.",
        appUrl,
      })
    default:
      return page({
        status: 503,
        title: "Your box is starting",
        text: "This takes about two minutes. The page reloads by itself.",
        appUrl,
        refresh: 10,
      })
  }
}
