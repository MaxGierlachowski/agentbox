import type { Context } from "hono"
import { html } from "hono/html"
import type { HonoEnv } from "../lib/http"

export const GOOGLE_AUTH = "https://accounts.google.com"

const CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "font-src 'self'",
  // The answer to the form leads on to Google.
  `form-action 'self' ${GOOGLE_AUTH}`,
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ")

type View =
  | { state: "ask"; request: string; service: "gmail" | "calendar" | "drive"; box: string }
  | { state: "done" | "denied" | "failed" | "gone" }

const NAMES = {
  en: { gmail: "Gmail", calendar: "Google Calendar", drive: "Google Drive" },
  de: { gmail: "Gmail", calendar: "Google Kalender", drive: "Google Drive" },
}
const TEXTS = {
  en: {
    ask: "Connect {service} to {box}?",
    why: "Your Agentbox can then read there, and write once you have confirmed it. Everybody with access to this Agentbox can use the connection, and what Ace reads goes to the AI you connected.",
    go: "Continue to Google",
    done: "Done. Close this tab and go on in Agentbox.",
    denied: "Nothing was connected. Close this tab and start again whenever you like.",
    failed: "Google did not let us through. Close this tab and try again in Agentbox.",
    gone: "This link is no longer valid, or belongs to an Agentbox of somebody else. Only its owner can connect Google. Start again in Agentbox.",
  },
  de: {
    ask: "{service} mit {box} verbinden?",
    why: "Deine Agentbox kann dort dann lesen, und schreiben, sobald du es bestätigt hast. Alle mit Zugang zu dieser Agentbox können die Verbindung benutzen, und was Ace liest, geht an die KI, die du verbunden hast.",
    go: "Weiter zu Google",
    done: "Fertig. Schließ diesen Tab und mach in Agentbox weiter.",
    denied: "Es wurde nichts verbunden. Schließ diesen Tab und fang jederzeit neu an.",
    failed:
      "Google hat uns nicht durchgelassen. Schließ diesen Tab und versuch es in Agentbox noch einmal.",
    gone: "Dieser Link gilt nicht mehr oder gehört zur Agentbox von jemand anderem. Nur ihr Besitzer kann Google verbinden. Fang in Agentbox neu an.",
  },
}

/** The few pages around a consent at Google, in the language of the browser. */
export function googlePage(c: Context<HonoEnv>, view: View) {
  const lang = c.req.header("accept-language")?.toLowerCase().startsWith("de") ? "de" : "en"
  const text = TEXTS[lang]
  const ask = view.state === "ask" ? view : null
  const title = ask
    ? text.ask.replace("{service}", NAMES[lang][ask.service]).replace("{box}", ask.box)
    : text[view.state as Exclude<View["state"], "ask">]
  c.header("Content-Security-Policy", CSP)
  return c.html(
    html`<!doctype html>
<html lang="${lang}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Agentbox</title>
<style>
  @font-face { font-family: Geist; src: url(/brand/geist.woff2) format("woff2"); font-weight: 100 900 }
  :root { color-scheme: light dark; --page: #fafafa; --card: #fff; --line: #e4e4e7; --text: #09090b; --soft: #52525b }
  @media (prefers-color-scheme: dark) {
    :root { --page: #09090b; --card: #18181b; --line: #27272a; --text: #fafafa; --soft: #a1a1aa }
  }
  * { box-sizing: border-box }
  body { display: grid; place-items: center; min-height: 100dvh; margin: 0; padding: 24px;
    background: var(--page); color: var(--text); font: 16px/1.5 Geist, system-ui, sans-serif }
  main { width: 100%; max-width: 440px; padding: 28px; border: 1px solid var(--line); border-radius: 16px; background: var(--card) }
  h1 { margin: 0; font-size: 20px; line-height: 1.35; font-weight: 600; text-wrap: balance }
  p { margin: 12px 0 24px; color: var(--soft) }
  button { width: 100%; min-height: 44px; border: 0; border-radius: 10px; background: #5b5bf6; color: #fff;
    font: inherit; font-weight: 500; cursor: pointer }
  button:focus-visible { outline: 2px solid var(--text); outline-offset: 2px }
</style>
<main>
  <h1>${title}</h1>
  ${
    ask &&
    html`<p>${text.why}</p>
  <form method="post" action="/api/google/open">
    <input type="hidden" name="request" value="${ask.request}">
    <button>${text.go}</button>
  </form>`
  }
</main>
</html>`,
    view.state === "gone" ? 404 : 200,
  )
}
