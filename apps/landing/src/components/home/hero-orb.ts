// "Mat orb" hero animation (Doop canvas "Agentbox Landing", frame Landing · Desktop).
// 1000 particles on a 16 s loop: stars gather into a sphere, the sphere "talks" while the task
// is typed, splits into three helpers, turns into a green check and dissolves again.
// Colors come from the CSS variables in global.css. Reduced motion shows the frame at t = 4 s.

const LOOP = 16
const COUNT = 1000
const STILL = 4
const TASK = "Fix the signup bug and send me a summary"
const STATES: [number, string][] = [
  [0, "Listening"],
  [2.6, "Planning"],
  [6.4, "Working"],
  [10.4, "Done"],
]

type Vec = [number, number]

const clamp = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const progress = (t: number, a: number, b: number) => clamp((t - a) / (b - a))
const lerp = (a: number, b: number, p: number) => a + (b - a) * p
const easeOut = (x: number) => 1 - (1 - x) ** 3
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2)
// 0 -> 1 between a and a + fadeIn, back to 0 between b - fadeOut and b.
const between = (t: number, a: number, b: number, fadeIn = 0.6, fadeOut = 0.5) =>
  easeOut(progress(t, a, a + fadeIn)) * (1 - easeInOut(progress(t, b - fadeOut, b)))
// Damped spring from 0 to 1.
function spring(t: number, z = 0.42, w = 13) {
  if (t <= 0) return 0
  const d = w * Math.sqrt(1 - z * z)
  return 1 - Math.exp(-z * w * t) * (Math.cos(d * t) + ((z * w) / d) * Math.sin(d * t))
}

// Seeded random so every visitor sees the same sky.
let seed = 11
const rnd = () => {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
const particles = Array.from({ length: COUNT }, (_, i) => ({
  sx: rnd(),
  sy: rnd(),
  delay: rnd() * 0.5,
  twinkle: rnd() * 6.28,
  size: 0.6 + rnd() * 1.4,
  group: i % 3,
  fy: 1 - (2 * (i + 0.5)) / COUNT, // Fibonacci sphere
  fa: i * 2.39996,
}))
type Particle = (typeof particles)[number]

/** Point on the slowly turning, tilted sphere; amp makes the surface wobble ("talking"). */
function onSphere(p: Particle, t: number, r: number, amp: number): [number, number, number] {
  const ring = Math.sqrt(1 - p.fy * p.fy)
  const a = p.fa + t * 0.35
  const x = Math.cos(a) * ring
  const z = Math.sin(a) * ring
  const y = p.fy
  const tilt = 0.35
  const y2 = y * Math.cos(tilt) - z * Math.sin(tilt)
  const z2 = y * Math.sin(tilt) + z * Math.cos(tilt)
  const w = 1 + amp * Math.sin(y * 7 + t * 6) * Math.sin(t * 3.1 + x * 4)
  return [x * r * w, y2 * r * w, z2]
}

/** Sample points of a check mark drawn on an offscreen canvas, one per particle. */
function checkPoints(radius: number): Vec[] {
  const r = Math.max(1, Math.round(radius))
  const c = document.createElement("canvas")
  c.width = c.height = r * 2
  const x = c.getContext("2d", { willReadFrequently: true })
  if (!x) return particles.map(() => [0, 0])
  x.strokeStyle = "#fff"
  x.lineWidth = r * 0.24
  x.lineCap = x.lineJoin = "round"
  x.beginPath()
  x.moveTo(r * 0.45, r * 1.05)
  x.lineTo(r * 0.85, r * 1.45)
  x.lineTo(r * 1.6, r * 0.6)
  x.stroke()
  const data = x.getImageData(0, 0, r * 2, r * 2).data
  const pts: Vec[] = []
  for (let y = 0; y < r * 2; y += 3)
    for (let xx = 0; xx < r * 2; xx += 3)
      if (data[(y * r * 2 + xx) * 4 + 3] > 128) pts.push([xx - r, y - r])
  return particles.map((_, i) => pts[Math.floor((i * pts.length) / COUNT)] ?? [0, 0])
}

export function mountOrb(box: HTMLElement) {
  const canvas = box.querySelector("canvas")
  const ctx = canvas?.getContext("2d")
  const q = <T extends HTMLElement>(sel: string) => box.querySelector<T>(sel)
  const halo = q("[data-halo]")
  const ask = q("[data-ask]")
  const askText = q("[data-ask-text]")
  const done = q("[data-done]")
  const stateText = q("[data-state]")
  const stateDot = q("[data-state-dot]")
  const helpers = [...box.querySelectorAll<HTMLElement>("[data-helper]")]
  if (!canvas || !ctx || !halo || !ask || !askText || !done || !stateText || !stateDot) return

  let w = 0
  let h = 0
  let dpr = 1
  let center: Vec = [0, 0]
  let radius = 0
  let hubs: Vec[] = []
  let check: Vec[] = []
  let colors: string[] = []
  let ok = ""
  let t = STILL

  const resize = () => {
    const css = getComputedStyle(document.documentElement)
    const token = (name: string) => css.getPropertyValue(name).trim()
    colors = [token("--color-accent-ink"), token("--color-fg"), token("--color-accent")]
    ok = token("--color-emerald-ink")
    w = box.clientWidth
    h = box.clientHeight
    dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    canvas.style.width = `${w}px`
    canvas.style.height = `${h}px`
    center = [w / 2, h * 0.46]
    radius = Math.min(w, h) * 0.34
    const [cx, cy] = center
    hubs = [
      [cx - radius * 0.95, cy - radius * 0.55],
      [cx + radius * 0.95, cy - radius * 0.45],
      [cx, cy + radius * 0.9],
    ]
    check = checkPoints(radius * 0.75)
    helpers.forEach((el, k) => {
      el.style.left = `${hubs[k][0]}px`
      el.style.top = `${hubs[k][1] + radius * 0.36 + 20}px`
    })
    draw(t)
  }

  const drawParticles = (t: number) => {
    const phase = (2 * Math.PI * t) / LOOP
    const talk = 0.05 * between(t, 2.4, 6, 0.4, 0.4)
    particles.forEach((p, i) => {
      const step = (a: number, b: number) => easeInOut(progress(t, a + p.delay, b + p.delay))
      const gather = step(0.2, 1.8)
      const split = step(6.2, 7.4)
      const tick = step(9.8, 11)
      const scatter = step(13.8, 15.2)
      const freeX = p.sx * w + Math.sin(phase + p.twinkle) * 12
      const freeY = p.sy * h + Math.cos(phase * 2 + p.twinkle) * 12
      let [x, y, z] = onSphere(p, t, radius, talk)
      x += center[0]
      y += center[1]
      if (split > 0) {
        const hub = hubs[p.group]
        const [a, b, c] = onSphere(p, t * 1.8, radius * 0.36, 0.06 * between(t, 7.4, 9.6))
        x = lerp(x, hub[0] + a, split)
        y = lerp(y, hub[1] + b, split)
        z = lerp(z, c, split)
      }
      if (tick > 0) {
        x = lerp(x, center[0] + check[i][0], tick)
        y = lerp(y, center[1] + check[i][1], tick)
        z = lerp(z, 1, tick)
      }
      const g = gather * (1 - scatter)
      x = lerp(freeX, x, g)
      y = lerp(freeY, y, g)
      const front = (z + 1) / 2
      ctx.globalAlpha = lerp(0.2 + 0.3 * Math.sin(t * 2 + p.twinkle) ** 2, 0.25 + 0.75 * front, g)
      ctx.fillStyle = tick * (1 - scatter) > 0.5 ? ok : colors[p.group]
      ctx.beginPath()
      ctx.arc(x, y, p.size * lerp(1, 0.7 + front * 0.9, g), 0, 6.283)
      ctx.fill()
    })
  }

  // Lines with travelling dots between the three helpers while they work.
  const drawLinks = (t: number) => {
    const s = easeInOut(progress(t, 6.2, 7.4)) * (1 - easeInOut(progress(t, 9.6, 10.4)))
    if (s <= 0.05) return
    ctx.strokeStyle = colors[0]
    ctx.fillStyle = colors[1]
    ctx.lineWidth = 1
    hubs.forEach((from, k) => {
      const to = hubs[(k + 1) % 3]
      ctx.globalAlpha = 0.25 * s
      ctx.beginPath()
      ctx.moveTo(from[0], from[1])
      ctx.lineTo(to[0], to[1])
      ctx.stroke()
      const along = (t * 0.7 + k / 3) % 1
      ctx.globalAlpha = s
      ctx.beginPath()
      ctx.arc(lerp(from[0], to[0], along), lerp(from[1], to[1], along), 2.5, 0, 6.283)
      ctx.fill()
    })
  }

  const drawOverlays = (t: number) => {
    halo.style.opacity = String(0.55 + 0.35 * Math.sin(t * 1.6) ** 2)
    halo.style.transform = `scale(${0.95 + 0.06 * Math.sin(t * 2)})`
    helpers.forEach((el, k) => {
      const p = spring(t - 7.3 - k * 0.12, 0.6, 12) * (1 - easeInOut(progress(t, 9.4, 9.9)))
      el.style.opacity = String(clamp(p))
      el.style.transform = `translate(-50%, 0) scale(${0.8 + 0.2 * p})`
    })
    ask.style.opacity = String(between(t, 2.2, 6.4, 0.4, 0.5))
    ask.style.transform = `translate(-50%, ${(1 - easeOut(progress(t, 2.2, 2.8))) * 12}px)`
    askText.textContent = TASK.slice(0, Math.floor(progress(t, 2.4, 5) * TASK.length)) || " "
    done.style.opacity = String(between(t, 11, 14.4, 0.4, 0.5))
    done.style.transform = `translate(-50%, ${(1 - spring(t - 11, 0.6, 12)) * 16}px)`
    const state = STATES.filter(([at]) => t >= at).pop()?.[1] ?? STATES[0][1]
    if (stateText.textContent !== state) stateText.textContent = state
    stateDot.classList.toggle("is-done", state === "Done")
  }

  const draw = (time: number) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    drawParticles(time)
    drawLinks(time)
    ctx.globalAlpha = 1
    drawOverlays(time)
  }

  // Run only while the hero is on screen and the tab is visible.
  const still = matchMedia("(prefers-reduced-motion: reduce)")
  let onScreen = false
  let frame = 0
  let last = 0
  const tick = (now: number) => {
    t = (t + Math.min(0.1, (now - last) / 1000)) % LOOP
    last = now
    draw(t)
    frame = requestAnimationFrame(tick)
  }
  const update = () => {
    const run = onScreen && !document.hidden && !still.matches
    if (run && !frame) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    } else if (!run && frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    if (still.matches && t !== STILL) {
      t = STILL
      draw(t)
    }
  }

  new ResizeObserver(resize).observe(box)
  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting
    update()
  }).observe(box)
  document.addEventListener("visibilitychange", update)
  still.addEventListener("change", update)
}
