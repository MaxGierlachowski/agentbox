"use client"

import { usePathname } from "next/navigation"
import { useEffect, useRef } from "react"

/**
 * After a client side navigation, move focus to the new page's heading so keyboard and screen
 * reader users start at the top of the new page instead of on a button that no longer exists.
 * The first load is left alone (the browser starts at the document). Headings render after
 * data loads on some pages, so it waits briefly for one to appear. `watch` adds a value whose
 * change counts as a navigation too (the onboarding `?step=`).
 */
export function RouteFocus({ watch = "" }: { watch?: string }) {
  const path = `${usePathname()}|${watch}`
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    let tries = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const before = document.activeElement
    const focus = () => {
      const active = document.activeElement
      // Something on the new page already took focus (an autofocus field, a dialog).
      if (active && active !== document.body && active !== before) return
      const heading = document.querySelector<HTMLElement>("main h1")
      if (heading) {
        if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1")
        heading.focus({ preventScroll: true })
        return
      }
      if (tries++ < 20) timer = setTimeout(focus, 100)
    }
    timer = setTimeout(focus, 0)
    return () => clearTimeout(timer)
  }, [path])
  return null
}
