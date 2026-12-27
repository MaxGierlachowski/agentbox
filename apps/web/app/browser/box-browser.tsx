"use client"

import { AceSphere } from "@workspace/ui/composites/stage/ace-sphere"
import { useEffect, useRef, useState } from "react"
import { useMounted } from "@/lib/use-mounted"
import { forwardPaste } from "./paste"

const STREAM = "/browser/stream/"
/** In a frame KasmVNC hides its own controls. It must not read the clipboard by itself (paste.ts). */
const SRC = `${STREAM}?${new URLSearchParams({
  path: "browser/stream/websockify",
  autoconnect: "true",
  resize: "scale",
  enable_webp: "true",
  clipboard_up: "true",
  clipboard_down: "true",
  clipboard_seamless: "false",
  reconnect: "false",
})}`
const RETRY_MS = 2000
const CONNECT_TIMEOUT_MS = 15_000

type State = "connecting" | "connected" | "lost"

/** The box's Chrome and nothing else: Ace's sphere until the picture is there, and again if it is lost. */
export function BoxBrowser() {
  const frame = useRef<HTMLIFrameElement>(null)
  const mounted = useMounted()
  const [state, setState] = useState<State>("connecting")
  const [attempt, setAttempt] = useState(0)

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
      stream.focus()
      if (matchMedia("(pointer: coarse)").matches)
        stream.postMessage({ action: "show_keyboard_controls" }, location.origin)
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [])

  // The stream restarts with the box's services: keep trying, so nobody has to reload the page.
  useEffect(() => {
    if (state === "connected") return
    const retry = () => {
      setState("connecting")
      setAttempt(attempt + 1)
    }
    const timer = setTimeout(retry, state === "lost" ? RETRY_MS : CONNECT_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [state, attempt])

  const onLoad = () => {
    const stream = frame.current?.contentWindow
    if (!stream) return
    // Signed out meanwhile: the login belongs into the whole tab.
    if (stream.location.pathname.startsWith("/login")) window.location.reload()
    // An error page of Caddy: the stream itself is not back yet.
    else if (!stream.document.getElementById("noVNC_container")) setState("lost")
    else forwardPaste(stream)
  }

  return (
    <main className="dark fixed inset-0 bg-background text-foreground">
      <h1 className="sr-only">The browser of your Agentbox</h1>
      {/* Not in the static page: it could connect before anyone listens. */}
      {mounted && (
        <iframe
          key={attempt}
          ref={frame}
          src={SRC}
          title="The browser of your Agentbox"
          allow="clipboard-write"
          onLoad={onLoad}
          className="size-full border-0"
        />
      )}
      {state !== "connected" && (
        <div
          role="status"
          className="absolute inset-0 flex flex-col items-center justify-center gap-6 bg-background"
        >
          <AceSphere size={120} waiting />
          <p className="text-muted-foreground text-sm">
            {attempt === 0 && state === "connecting"
              ? "Opening the browser"
              : "Connecting to the browser again"}
          </p>
        </div>
      )}
    </main>
  )
}
