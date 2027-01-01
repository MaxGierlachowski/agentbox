"use client"

import { MISSING_RIGHT_STATUS } from "@workspace/contract"
import { AceSphere } from "@workspace/ui/composites/stage/ace-sphere"
import { type CSSProperties, useEffect, useRef, useState } from "react"
import { t } from "@/lib/i18n"
import { useMounted } from "@/lib/use-mounted"
import { forwardPaste } from "./paste"
import { stageFor } from "./stage"
import { TouchStage } from "./touch-stage"

const STREAM = "/browser/stream/"
/**
 * In a frame KasmVNC hides its own controls. It must not read the clipboard by itself (paste.ts). `remote` gives the
 * box's screen the size of the frame, so no bars are left (stage.ts). A touch device leaves the screen as it is and
 * zooms into it itself (touch-stage.tsx).
 */
const srcFor = (touch: boolean) =>
  `${STREAM}?${new URLSearchParams({
    path: "browser/stream/websockify",
    autoconnect: "true",
    resize: touch ? "scale" : "remote",
    enable_webp: "true",
    clipboard_up: "true",
    clipboard_down: "true",
    clipboard_seamless: "false",
    reconnect: "false",
  })}`
const RETRY_MS = 2000
const CONNECT_TIMEOUT_MS = 15_000

const isTouch = () => matchMedia("(pointer: coarse)").matches

/** Somebody with another window size may have changed the screen meanwhile: whoever moves the pointer gets it back. */
function claimScreen(stream: Window) {
  const canvas = stream.document.querySelector<HTMLCanvasElement>("#noVNC_container canvas")
  // KasmVNC then asks for the size of the frame.
  if (canvas && canvas.height !== stream.innerHeight) stream.dispatchEvent(new Event("resize"))
}

type State = "connecting" | "connected" | "lost" | "refused"

/** Caddy asks the box about the right for this page, too. */
const isRefused = () =>
  fetch("/browser/", { cache: "no-store" }).then(
    (res) => res.status === MISSING_RIGHT_STATUS,
    () => false,
  )

/** The box's Chrome and nothing else: Ace's sphere until the picture is there, and again if it is lost. */
export function BoxBrowser() {
  const frame = useRef<HTMLIFrameElement>(null)
  const mounted = useMounted()
  const [state, setState] = useState<State>("connecting")
  const [attempt, setAttempt] = useState(0)
  const [stage, setStage] = useState<CSSProperties>()

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const stream = frame.current?.contentWindow
      if (!stream || e.source !== stream) return
      const { action, value } = e.data ?? {}
      if (action === "clipboardrx") void navigator.clipboard?.writeText(value).catch(() => {})
      if (action !== "connection_state") return
      if (value === "disconnected") setState("lost")
      if (value !== "connected") return
      setState("connected")
      if (!isTouch()) stream.focus()
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [])

  useEffect(() => {
    if (isTouch()) return
    const fit = () => setStage(stageFor(window.innerWidth, window.innerHeight))
    fit()
    window.addEventListener("resize", fit)
    return () => window.removeEventListener("resize", fit)
  }, [])

  // The stream restarts with the box's services: keep trying, so nobody has to reload the page.
  useEffect(() => {
    if (state === "connected" || state === "refused") return
    let over = false
    const retry = async () => {
      const refused = await isRefused()
      if (over) return
      if (refused) return setState("refused")
      setState("connecting")
      setAttempt(attempt + 1)
    }
    const timer = setTimeout(retry, state === "lost" ? RETRY_MS : CONNECT_TIMEOUT_MS)
    return () => {
      over = true
      clearTimeout(timer)
    }
  }, [state, attempt])

  const onLoad = () => {
    const stream = frame.current?.contentWindow
    if (!stream) return
    // Signed out meanwhile: the login belongs into the whole tab.
    if (stream.location.pathname.startsWith("/login")) window.location.reload()
    // An error page of Caddy: the stream itself is not back yet.
    else if (!stream.document.getElementById("noVNC_container")) setState("lost")
    else {
      forwardPaste(stream)
      if (!isTouch()) stream.addEventListener("pointermove", () => claimScreen(stream))
    }
  }

  return (
    <main className="dark fixed inset-0 overflow-hidden bg-background text-foreground">
      <h1 className="sr-only">{t("The browser of your Agentbox")}</h1>
      {/* Not in the static page: it could connect before anyone listens. */}
      {mounted && state !== "refused" && (
        <iframe
          key={attempt}
          ref={frame}
          src={srcFor(isTouch())}
          style={stage}
          title={t("The browser of your Agentbox")}
          allow="clipboard-write"
          onLoad={onLoad}
          className="size-full border-0"
        />
      )}
      {mounted && state !== "refused" && isTouch() && (
        <TouchStage frame={frame} connected={state === "connected"} onStage={setStage} />
      )}
      {state !== "connected" && (
        <div
          role="status"
          className="absolute inset-0 flex flex-col items-center justify-center gap-6 bg-background"
        >
          <AceSphere size={120} waiting={state !== "refused"} />
          <p className="text-balance px-6 text-center text-muted-foreground text-sm">
            {state === "refused"
              ? t("You may not use this browser. Ask the owner or an admin of this box.")
              : attempt === 0 && state === "connecting"
                ? t("Opening the browser")
                : t("Connecting to the browser again")}
          </p>
        </div>
      )}
    </main>
  )
}
