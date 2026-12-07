// A visible cursor and click ripples for recorded videos (Playwright videos don't show the OS
// cursor). Add with `context.addInitScript(cursorScript)`, or `(cursorScript, true)` for a fingertip
// on phone recordings.
export const cursorScript = (touch = false) => {
  const install = () => {
    if (document.getElementById("__demo_cursor")) return
    const c = document.createElement("div")
    c.id = "__demo_cursor"
    const last = JSON.parse(sessionStorage.getItem("__demo_cursor") ?? "[-100,-100]") as [
      number,
      number,
    ]
    Object.assign(c.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "26px",
      height: "26px",
      pointerEvents: "none",
      zIndex: "2147483647",
      transform: `translate(${last[0] - 4}px, ${last[1] - 3}px)`,
    })
    c.innerHTML = touch
      ? '<div style="width:34px;height:34px;margin:-8px 0 0 -9px;border-radius:50%;background:rgba(17,17,17,.22);border:2px solid rgba(255,255,255,.9)"></div>'
      : '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2.5l6.8 18 2.4-7.4 7.3-2.6z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'
    document.documentElement.appendChild(c)
    addEventListener(
      "mousemove",
      (e) => {
        c.style.transform = `translate(${e.clientX - 4}px, ${e.clientY - 3}px)`
        sessionStorage.setItem("__demo_cursor", JSON.stringify([e.clientX, e.clientY]))
      },
      true,
    )
    addEventListener(
      "mousedown",
      (e) => {
        const r = document.createElement("div")
        Object.assign(r.style, {
          position: "fixed",
          left: `${e.clientX - 20}px`,
          top: `${e.clientY - 20}px`,
          width: "40px",
          height: "40px",
          borderRadius: "50%",
          background: "rgba(79,70,229,.25)",
          border: "2px solid rgba(79,70,229,.9)",
          pointerEvents: "none",
          zIndex: "2147483646",
          transition: "transform .55s ease-out, opacity .55s ease-out",
        })
        document.documentElement.appendChild(r)
        requestAnimationFrame(() => {
          r.style.transform = "scale(1.9)"
          r.style.opacity = "0"
        })
        setTimeout(() => r.remove(), 700)
      },
      true,
    )
  }
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", install)
  else install()
}
