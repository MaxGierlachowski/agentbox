import { useEffect, useRef } from "react"

/** Ace: the introduction's opening sphere (scene.ts, `sph`), all colour points together. Busy: it breathes while one waits. */
const ORB_COLORS = ["#8b89ff", "#fafafa", "#615fff"]
function drawOrb(ctx: CanvasRenderingContext2D, size: number, t: number, wave: number) {
  const count = Math.min(900, Math.round(30 + size * 3.4)),
    dot = Math.min(1, 0.42 + size / 260),
    radius = size * 0.47
  ctx.clearRect(0, 0, size, size)
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count,
      ring = Math.sqrt(1 - y * y),
      angle = i * 2.39996 + t * 0.35
    const x = Math.cos(angle) * ring,
      z = Math.sin(angle) * ring
    const tilted = y * Math.cos(0.35) - z * Math.sin(0.35),
      front = (y * Math.sin(0.35) + z * Math.cos(0.35) + 1) / 2
    const w = radius * (1 + wave * Math.sin(y * 7 + t * 6) * Math.sin(t * 3.1 + x * 4))
    ctx.globalAlpha = 0.25 + 0.75 * front
    ctx.fillStyle = ORB_COLORS[i % 3] ?? "#fafafa"
    ctx.beginPath()
    ctx.arc(
      size / 2 + x * w,
      size / 2 + tilted * w,
      (0.6 + (Math.abs(Math.sin(i * 127.1) * 4375) % 1) * 1.3) * (0.7 + front * 0.9) * dot,
      0,
      7,
    )
    ctx.fill()
  }
}
export function Orb({
  size = 28,
  busy,
  className,
}: {
  size?: number
  busy?: boolean
  className?: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = ref.current!.getContext("2d")!,
      still = matchMedia("(prefers-reduced-motion: reduce)").matches
    ctx.setTransform(3, 0, 0, 3, 0, 0)
    let raf = 0
    const frame = (ms: number) => {
      drawOrb(ctx, size, 4 + ms / 1000, busy ? 0.05 : 0)
      if (!still) raf = requestAnimationFrame(frame)
    }
    frame(0)
    return () => cancelAnimationFrame(raf)
  }, [size, busy])
  return (
    <canvas
      ref={ref}
      width={size * 3}
      height={size * 3}
      aria-hidden
      className={className}
      style={{ width: size, height: size, flexShrink: 0, display: "block" }}
    />
  )
}
