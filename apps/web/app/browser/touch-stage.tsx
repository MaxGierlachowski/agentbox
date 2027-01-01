"use client"

import { Button } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import { Textarea } from "@workspace/ui/components/textarea"
import {
  ArrowRightToLineIcon,
  ClipboardPasteIcon,
  KeyboardIcon,
  KeyboardOffIcon,
} from "lucide-react"
import {
  type CSSProperties,
  type PointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react"
import { t } from "@/lib/i18n"
import {
  EMPTY,
  type Key,
  keysFor,
  keysOf,
  type Stream,
  screenOf,
  sendClick,
  sendKeys,
  sendScroll,
} from "./keys"
import {
  clampView,
  type Point,
  panBy,
  reveal,
  type Size,
  startView,
  toScreen,
  type View,
  zoomAt,
} from "./view"

/** Until the stream says otherwise: the width is fixed (stage.ts), the height that of a usual window. */
const FALLBACK: Size = { width: 1600, height: 900 }
/** A finger that moves less is still tapping. */
const SLOP = 10

type Area = Size & { left: number; top: number }

/** The part of the window not covered by the on-screen keyboard. */
const areaNow = (): Area => {
  const v = window.visualViewport
  return v
    ? { width: v.width, height: v.height, left: v.offsetLeft, top: v.offsetTop }
    : { width: innerWidth, height: innerHeight, left: 0, top: 0 }
}

/** A second finger makes any touch a pinch, never a tap. */
type Gesture = { start: Point; moved: boolean }

/**
 * The box's browser on a touch screen. The box's screen keeps its size for everybody; the phone moves and zooms its
 * picture with the fingers, and a tap becomes a click right under the finger. Its own field brings the on-screen
 * keyboard, and what is typed there goes to the box as keys.
 */
export function TouchStage({
  frame,
  connected,
  onStage,
}: {
  frame: RefObject<HTMLIFrameElement | null>
  connected: boolean
  onStage: (style: CSSProperties) => void
}) {
  const [area, setArea] = useState<Area>(areaNow)
  const [screen, setScreen] = useState<Size>(FALLBACK)
  const [view, setViewState] = useState<View>(() => startView(FALLBACK, areaNow()))
  // Several moves can come before the next render: each one builds on the last.
  const current = useRef(view)
  const setView = (next: View | ((v: View) => View)) => {
    current.current = typeof next === "function" ? next(current.current) : next
    setViewState(current.current)
  }
  const [typing, setTyping] = useState(false)
  const [pasting, setPasting] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const typed = useRef(EMPTY)
  const pointers = useRef(new Map<number, Point>())
  const gesture = useRef<Gesture | null>(null)
  // The pixel last tapped: the field somebody is about to type in.
  const tapped = useRef<Point | null>(null)
  const started = useRef(false)

  const stream = () => (frame.current?.contentWindow as Stream | null) ?? null
  const send = (keys: Key[]) => {
    const s = stream()
    if (s && keys.length) sendKeys(s, keys)
  }

  useEffect(() => {
    const update = () => setArea(areaNow())
    const v = window.visualViewport
    v?.addEventListener("resize", update)
    v?.addEventListener("scroll", update)
    window.addEventListener("resize", update)
    // Safari zooms the whole page on a pinch, whatever the viewport says.
    const keep = (e: Event) => e.preventDefault()
    document.addEventListener("gesturestart", keep)
    return () => {
      v?.removeEventListener("resize", update)
      v?.removeEventListener("scroll", update)
      window.removeEventListener("resize", update)
      document.removeEventListener("gesturestart", keep)
    }
  }, [])

  // The stream's canvas has the size of the box's screen, which a computer elsewhere may change.
  useEffect(() => {
    const s = frame.current?.contentWindow as Stream | null
    const canvas = connected && s ? screenOf(s) : null
    if (!s || !canvas) return
    const read = () => {
      if (!canvas.width || !canvas.height) return
      const size = { width: canvas.width, height: canvas.height }
      setScreen(size)
      // Readable from the start, once the screen's size is known.
      if (!started.current) setView(startView(size, areaNow()))
      started.current = true
    }
    read()
    const watch = new s.MutationObserver(read)
    watch.observe(canvas, { attributes: true, attributeFilter: ["width", "height"] })
    return () => watch.disconnect()
  }, [connected, frame])

  // The keyboard took part of the window: the field being typed in stays in sight.
  useEffect(() => {
    setView((v) =>
      typing && tapped.current
        ? reveal(v, tapped.current, screen, area)
        : clampView(v, screen, area),
    )
  }, [area, screen, typing])

  useEffect(() => {
    onStage({
      position: "absolute",
      left: 0,
      top: 0,
      width: screen.width,
      height: screen.height,
      transformOrigin: "0 0",
      transform: `translate(${area.left + view.x}px, ${area.top + view.y}px) scale(${view.scale})`,
      // The fingers belong to this page: KasmVNC would drag with the button held and zoom the page for everyone.
      pointerEvents: "none",
    })
  }, [onStage, screen, area, view])

  const at = (e: PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - box.left, y: e.clientY - box.top }
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, at(e))
    if (pointers.current.size === 1) gesture.current = { start: at(e), moved: false }
    else if (gesture.current) gesture.current = { ...gesture.current, moved: true }
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const before = pointers.current.get(e.pointerId)
    const g = gesture.current
    if (!before || !g) return
    const now = at(e)
    const [a, b] = [...pointers.current.values()]
    pointers.current.set(e.pointerId, now)
    if (a && b) {
      const [c, d] = [...pointers.current.values()] as [Point, Point]
      const mid = (p: Point, q: Point) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 })
      const from = mid(a, b)
      const to = mid(c, d)
      const factor = Math.hypot(c.x - d.x, c.y - d.y) / (Math.hypot(a.x - b.x, a.y - b.y) || 1)
      setView(
        (v) =>
          panBy(zoomAt(v, factor, to, screen, area), to.x - from.x, to.y - from.y, screen, area)
            .view,
      )
      return
    }
    if (!g.moved && Math.hypot(now.x - g.start.x, now.y - g.start.y) < SLOP) return
    gesture.current = { ...g, moved: true }
    const { view: next, rest } = panBy(
      current.current,
      now.x - before.x,
      now.y - before.y,
      screen,
      area,
    )
    setView(next)
    // At the screen's edge the finger scrolls the page on the box, as on any phone.
    const s = stream()
    const pixel = toScreen(next, now)
    if (s) sendScroll(s, pixel.x, pixel.y, -rest.x / next.scale, -rest.y / next.scale)
  }

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return
    const g = gesture.current
    if (pointers.current.size > 0) return
    gesture.current = null
    if (!g || g.moved || e.type !== "pointerup") return
    const pixel = toScreen(current.current, g.start)
    const s = stream()
    if (!s) return
    tapped.current = pixel
    sendClick(s, pixel.x, pixel.y)
    // KasmVNC focuses its canvas on a click, which would close the on-screen keyboard.
    if (typing) input.current?.focus({ preventScroll: true })
  }

  const onInput = () => {
    const field = input.current
    if (!field) return
    send(keysFor(typed.current, field.value))
    typed.current = field.value
    if (field.value === "" || field.value.includes("\n") || field.value.length > 200) reset()
  }
  const reset = () => {
    const field = input.current
    if (field) {
      field.value = EMPTY
      field.setSelectionRange(EMPTY.length, EMPTY.length)
    }
    typed.current = EMPTY
  }

  const toggleKeyboard = () => {
    const field = input.current
    if (!field) return
    if (typing) field.blur()
    else field.focus({ preventScroll: true })
  }

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text) return send(keysOf(text))
    } catch {
      // Refused, or not offered at all, as in an app's web view: the text is pasted by hand.
    }
    setPasting(true)
  }

  // A button must not take the focus from the field, or the keyboard goes away.
  const keepFocus = (e: PointerEvent) => e.preventDefault()

  return (
    <div
      className="fixed"
      style={{ left: area.left, top: area.top, width: area.width, height: area.height }}
    >
      <div
        data-testid="touch-surface"
        className="absolute inset-0 touch-none select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      />
      <textarea
        ref={input}
        aria-label={t("Type into the browser")}
        defaultValue={EMPTY}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="enter"
        onInput={onInput}
        onKeyDown={(e) => {
          if (e.key !== "Tab") return
          e.preventDefault()
          send(["Tab"])
        }}
        onFocus={() => {
          reset()
          setTyping(true)
        }}
        onBlur={() => {
          setTyping(false)
          reset()
        }}
        className="pointer-events-none absolute bottom-0 left-0 size-px resize-none opacity-0"
      />
      {connected && (
        <div
          className="absolute flex gap-1 rounded-full border bg-background/85 p-1 shadow-lg backdrop-blur"
          style={{
            right: "max(0.75rem, env(safe-area-inset-right))",
            bottom: typing ? "0.5rem" : "max(0.75rem, env(safe-area-inset-bottom))",
          }}
        >
          {typing && (
            <Button
              variant="ghost"
              size="icon-lg"
              className="rounded-full"
              aria-label={t("Tab")}
              onPointerDown={keepFocus}
              onClick={() => send(["Tab"])}
            >
              <ArrowRightToLineIcon />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-lg"
            className="rounded-full"
            aria-label={t("Paste")}
            onPointerDown={keepFocus}
            onClick={() => void paste()}
          >
            <ClipboardPasteIcon />
          </Button>
          <Button
            variant={typing ? "secondary" : "ghost"}
            size="icon-lg"
            className="rounded-full"
            aria-label={typing ? t("Hide the keyboard") : t("Show the keyboard")}
            onPointerDown={keepFocus}
            onClick={toggleKeyboard}
          >
            {typing ? <KeyboardOffIcon /> : <KeyboardIcon />}
          </Button>
        </div>
      )}
      <PasteDialog
        open={pasting}
        onOpenChange={setPasting}
        onPaste={(text) => send(keysOf(text))}
      />
    </div>
  )
}

/** Where the clipboard cannot be read, the text is pasted into a field of this page and typed from there. */
function PasteDialog({
  open,
  onOpenChange,
  onPaste,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onPaste: (text: string) => void
}) {
  const [text, setText] = useState("")
  const close = () => {
    setText("")
    onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Paste text")}</DialogTitle>
          <DialogDescription>
            {t("Paste it here. It is typed into the browser where you tapped last.")}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label={t("Text to paste")}
        />
        <DialogFooter>
          <Button
            disabled={!text}
            onClick={() => {
              onPaste(text)
              close()
            }}
          >
            {t("Type it in")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
