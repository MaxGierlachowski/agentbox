/**
 * Pasting into the box's Chrome. KasmVNC would read the clipboard on the first click, and the
 * question the browser then asks takes the keyboard away in the middle of a sign in. A paste event
 * brings the text without any question, so Cmd/Ctrl+V first becomes one and then goes to the box.
 */
export function forwardPaste(stream: Window) {
  let pressed: KeyboardEvent | null = null

  stream.addEventListener(
    "keydown",
    (e) => {
      const paste = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "v"
      if (!paste || !e.isTrusted) return
      pressed = e
      e.stopImmediatePropagation()
    },
    true,
  )

  stream.addEventListener(
    "paste",
    (e) => {
      const target = pressed?.target
      if (!pressed || !target) return
      e.preventDefault()
      const { key, code, keyCode, ctrlKey, metaKey, shiftKey } = pressed
      pressed = null
      const value = e.clipboardData?.getData("text/plain")
      // Events, not postMessage: the text has to be on the box before the keys are.
      if (value)
        stream.dispatchEvent(
          new MessageEvent("message", { data: { action: "clipboardsnd", value } }),
        )
      const send = (type: string, init: KeyboardEventInit) =>
        target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
      send("keydown", { key, code, keyCode, ctrlKey, metaKey, shiftKey })
      // KasmVNC turns Cmd into Ctrl, and macOS never reports that the V was let go.
      if (metaKey) {
        send("keyup", { key, code, keyCode })
        send("keyup", { key: "Control", code: "ControlLeft", keyCode: 17 })
      }
    },
    true,
  )
}
