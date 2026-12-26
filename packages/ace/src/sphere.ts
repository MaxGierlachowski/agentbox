// @ts-nocheck Copy of agentbox-ui shared/ace. Do not edit, run `bun scripts/sync-ace.ts`.
// Ace: the introduction's opening sphere, all colour points together, 1 turn in 18 s. It stands wherever someone
// waits for Ace or the Agentbox. The introduction (scene.ts) turns its own points with the same `spherePoint`.
//
// Self-contained on purpose (no imports, browser globals only in mountSphere): it runs in the page, in a WebView
// (app/scripts/onboarding-scene.mjs) and, copied, in the agentbox repository (packages/ace).

export type SphereTone = 'dark' | 'light'
/** The three colour groups, as on the introduction's stage. On a light page the white one would vanish. */
export const SPHERE_COLORS: Record<SphereTone, string[]> = {
  dark: ['#8b89ff', '#fafafa', '#615fff'],
  light: ['#8b89ff', '#312c85', '#615fff'],
}
/** The moment of the still picture, and where the motion starts. */
export const SPHERE_START = 4
const WAVE = 0.05

/** A point of the unit sphere (`fy` its height, `fa` its angle) at time `t`: x, y scaled to radius `R`, z from -1 to 1. */
export function spherePoint(fy: number, fa: number, t: number, R: number, amp: number) {
  const r = Math.sqrt(1 - fy * fy), a = fa + t * 0.35
  const x = Math.cos(a) * r, z = Math.sin(a) * r, y = fy
  const y2 = y * Math.cos(0.35) - z * Math.sin(0.35), z2 = y * Math.sin(0.35) + z * Math.cos(0.35)
  const w = 1 + amp * Math.sin(y * 7 + t * 6) * Math.sin(t * 3.1 + x * 4)
  return [x * R * w, y2 * R * w, z2]
}

/** Calls `dot` for every point of a sphere drawn into a `size` × `size` box. Small ones get fewer, finer points. One
 *  colour group after the other: a canvas is quicker that way. */
function eachDot(size: number, t: number, wave: number, dot: (x: number, y: number, r: number, alpha: number, group: number) => void) {
  const count = Math.min(900, Math.round(30 + size * 3.4)), scale = Math.min(1, 0.42 + size / 260)
  for (let group = 0; group < 3; group++) for (let i = group; i < count; i += 3) {
    const [x, y, z] = spherePoint(1 - (2 * (i + 0.5)) / count, i * 2.39996, t, size * 0.47, wave)
    const front = (z + 1) / 2, own = 0.6 + (Math.abs(Math.sin(i * 127.1) * 4375) % 1) * 1.3
    dot(size / 2 + x, size / 2 + y, own * (0.7 + front * 0.9) * scale, 0.25 + 0.75 * front, group)
  }
}

export function drawSphere(ctx: CanvasRenderingContext2D, size: number, t: number, waiting: boolean, tone: SphereTone) {
  let color = -1
  ctx.clearRect(0, 0, size, size)
  eachDot(size, t, waiting ? WAVE : 0, (x, y, r, alpha, group) => {
    if (group !== color) ctx.fillStyle = SPHERE_COLORS[tone][color = group]
    ctx.globalAlpha = alpha
    ctx.beginPath()
    ctx.arc(x, y, r, 0, 6.283)
    ctx.fill()
  })
}

/** The still picture as a few SVG paths (colour × four depths), for places without a canvas. */
export function spherePaths(size: number, tone: SphereTone) {
  const paths = SPHERE_COLORS[tone].flatMap((color) => [0.34, 0.53, 0.72, 0.91].map((opacity) => ({ color, opacity, d: '' })))
  const n = (v: number) => v.toFixed(2)
  eachDot(size, SPHERE_START, 0, (x, y, r, alpha, group) => {
    const depth = Math.min(3, Math.floor((alpha - 0.25) / 0.1875))
    paths[group * 4 + depth].d += `M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0`
  })
  return paths
}

export type SphereOptions = { size: number; waiting: boolean; tone: SphereTone }

/** Turns the sphere on a canvas. It rests off screen and in a hidden tab, and stands still with reduced motion. */
export function mountSphere(canvas: HTMLCanvasElement, { size, waiting, tone }: SphereOptions) {
  const dpr = Math.min(3, Math.max(2, devicePixelRatio || 1))
  canvas.width = canvas.height = Math.round(size * dpr)
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  // 60 pictures a second while someone waits; at rest it turns slowly and 30 look the same.
  const pause = 1000 / (waiting ? 60 : 30) - 4
  let raf = 0, last = 0, onScreen = true
  const frame = (ms: number) => {
    raf = requestAnimationFrame(frame)
    if (ms - last < pause) return
    last = ms
    drawSphere(ctx, size, SPHERE_START + ms / 1000, waiting, tone)
  }
  const update = () => {
    cancelAnimationFrame(raf)
    if (still.matches) drawSphere(ctx, size, SPHERE_START, false, tone)
    else if (onScreen && !document.hidden) raf = requestAnimationFrame(frame)
  }
  const seen = new IntersectionObserver((entries) => { onScreen = entries[entries.length - 1].isIntersecting; update() })
  drawSphere(ctx, size, SPHERE_START, false, tone)
  update()
  seen.observe(canvas)
  still.addEventListener('change', update)
  document.addEventListener('visibilitychange', update)
  return () => {
    cancelAnimationFrame(raf)
    seen.disconnect()
    still.removeEventListener('change', update)
    document.removeEventListener('visibilitychange', update)
  }
}
