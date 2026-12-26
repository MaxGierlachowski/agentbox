"use client"

import { mountSphere } from "@workspace/ace/sphere"
import { cn } from "cn"
import { useEffect, useRef } from "react"

/** Ace: the introduction's sphere, for a dark stage. It stands wherever someone waits for Ace or the Agentbox. */
export function AceSphere({
  size = 28,
  waiting = false,
  className,
}: {
  /** 28 next to a line of text, 120 on a page that waits. */
  size?: number
  /** Someone waits: the sphere breathes. */
  waiting?: boolean
  className?: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (canvas.current) return mountSphere(canvas.current, { size, waiting, tone: "dark" })
  }, [size, waiting])
  return (
    <canvas
      ref={canvas}
      aria-hidden
      data-slot="ace-sphere"
      className={cn("block shrink-0", className)}
      style={{ width: size, height: size }}
    />
  )
}
