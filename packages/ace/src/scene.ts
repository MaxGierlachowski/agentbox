// @ts-nocheck Copy of agentbox-ui shared/ace. Do not edit, run `bun scripts/sync-ace.ts`.
// The onboarding's stage: the Doop frame's own drawing code (canvas ALAjzhpB8M, frames wvD4tuRLdE phone /
// 0yU9cRErkI desktop, saved verbatim in design-changes/onboarding-final-2/frame.html), turned from a 39.2 s loop
// into steps. Every number, curve and spring below is the frame's; what changed is written down in
// design-changes/onboarding-final-2.md. Two clocks: `t` is the frame's timeline (intros, outros, the Ace story),
// it plays a step's intro, stops at the step's hold point and moves on when the app says `advance()`; `a` is
// wall time and drives what never stops (particles drifting, blobs, the sphere turning, the CTA's shimmer).
//
// Browser globals only, and no import but the sphere: on the web it runs in the page (in a shadow root), on
// iOS / Android app/scripts/onboarding-scene.mjs compiles both files into scene-doc.ts for a WebView. The agentbox
// repository holds a copy of this folder (its scripts/sync-ace.ts).

import { spherePoint } from './sphere'

export type SceneStep = 'welcome' | 'how' | 'ace' | 'labels' | 'notifications' | 'ready'
export type SceneLevel = 'cautious' | 'normal' | 'full'
export type SceneText = {
  skip: string
  /** Each title's lines; Ace's is [before, name]. */
  lines: Record<SceneStep, string[]>
  sub: Partial<Record<SceneStep, string>>
  cta: Record<SceneStep, string>
  /** [label, title, text, status] */
  cards: string[][]
  /** The board's columns: [name, what a card there means], in the order new, doing, waiting, done. */
  columns: string[][]
  labels: string[]
  /** [who, when, title, text] */
  notes: string[][]
  trip: string
  ace: { who: string; listening: string; speaking: string; caps: string[]; levels: string[]; descs: string[]; helpers: string[]; done: string; without: string }
}
export type SceneInit = {
  steps: SceneStep[]
  level: SceneLevel
  text: SceneText
  /** Safe area (status bar, home indicator) and room for the macOS traffic lights, in px. */
  insets: { top: number; bottom: number; left: number }
  reduced: boolean
  /** The Agentbox is still being built: a notice above the steps says how far it is. */
  build?: SceneBuild
}
/** `progress` from 0 to 1; 1 is ready. */
export type SceneBuild = { label: string; progress: number }
export type SceneEvent = { type: 'next'; step: SceneStep } | { type: 'skip' } | { type: 'without' } | { type: 'pick'; level: SceneLevel }
export type Scene = { advance(): void; setBuild(b: SceneBuild): void; seek(t: number): void; destroy(): void }

export function mountScene(host: HTMLElement | ShadowRoot, init: SceneInit, send: (e: SceneEvent) => void): Scene {
  const TOKENS = '--color-onb-stage:#07070c;--color-onb-glow:#8b89ff;--color-foreground:#fafafa;--color-muted-foreground:#9f9fa9;--color-primary:#615fff;--color-primary-foreground:#ffffff;--color-success:#10b981;--color-warning:#f59e0b;--color-info:#6366f1;--color-label-orange:#f97316;--color-label-amber:#f59e0b;--color-label-green:#22c55e;--color-label-teal:#14b8a6;--color-label-blue:#3b82f6;--color-label-violet:#8b5cf6;--color-label-pink:#ec4899;--font-sans:"Geist Variable",var(--font-geist-sans,"Geist"),-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;--font-weight-medium:500;--font-weight-semibold:600;--font-weight-bold:700;--text-meta:11px;--text-xs:12px;--text-dense:13px;--text-sm:14px;--text-touch:15px;--text-base:16px;--text-onb-hero:28px;--text-onb-display:40px;--text-onb-kinetic:64px;--text-onb-kinetic-lg:112px;--radius-md:6px;--radius-lg:8px;--radius-xl:11px;--radius-sheet:16px;--radius-full:9999px'
  const CSS = `
*{margin:0;box-sizing:border-box}
.onb{${TOKENS};position:absolute;left:0;top:0;overflow:hidden;transform-origin:0 0;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent}
.onb{background:var(--color-onb-stage);color:var(--color-foreground);font-family:var(--font-sans);-webkit-font-smoothing:antialiased}
.onb{font-size:16px;font-weight:400;font-style:normal;line-height:normal;letter-spacing:normal;font-feature-settings:normal;text-align:left;text-transform:none;white-space:normal}
[role=button],[role=radio]{cursor:pointer}
.blob{position:absolute;border-radius:50%;filter:blur(70px);opacity:.55;will-change:transform}
.grain{position:absolute;inset:0;background-image:radial-gradient(rgba(255,255,255,.035) 1px,transparent 1px);background-size:3px 3px;pointer-events:none}
.top{position:absolute;z-index:5;left:24px;right:24px;top:max(58px,calc(var(--sat) + 11px));display:flex;align-items:center;gap:6px}
.seg{flex:1;height:3px;border-radius:2px;background:rgba(255,255,255,.12);overflow:hidden}
.seg i{display:block;height:100%;width:0;background:var(--color-foreground)}
.skip{font-size:var(--text-dense);color:var(--color-muted-foreground);margin-left:12px}
.type{position:absolute;left:24px;right:24px;top:118px}
.sc{position:absolute;left:0;right:0;top:0}
.ln{display:block;overflow:hidden;font-size:var(--text-onb-kinetic);font-weight:var(--font-weight-bold);letter-spacing:-.045em;line-height:1.02;padding-bottom:4px}
.ln>span{display:inline-block;will-change:transform}
.glow{color:var(--color-onb-glow)}
.sub{font-size:var(--text-touch);line-height:1.5;color:var(--color-muted-foreground);margin-top:14px;max-width:330px}
.ln.s{font-size:var(--text-onb-hero);line-height:1.15}
.cols{position:absolute;left:0;right:0;top:488px;display:grid;gap:9px}
.cols div{display:flex;align-items:baseline;gap:8px;font-size:var(--text-sm);line-height:19px;color:var(--color-muted-foreground)}
.cols .dot{align-self:center;flex:none}
.cols b{width:58px;flex:none;font-weight:var(--font-weight-semibold);color:var(--color-foreground)}
.small{font-size:var(--text-onb-hero);font-weight:var(--font-weight-bold);letter-spacing:-.03em;line-height:1.1}
.stage{position:absolute;left:0;right:0;top:330px;height:400px}
.card{position:absolute;left:50%;top:60px;width:262px;margin-left:-131px;padding:16px;border-radius:var(--radius-sheet);background:rgba(24,24,27,.86);border:1px solid rgba(255,255,255,.09);box-shadow:0 30px 60px -20px rgba(0,0,0,.7);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);transform-origin:50% 120%}
.card b{display:block;font-size:var(--text-touch);font-weight:var(--font-weight-semibold);margin:10px 0 4px}
.card p{font-size:var(--text-dense);color:var(--color-muted-foreground)}
.chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:var(--radius-md);font-size:var(--text-meta);font-weight:var(--font-weight-medium)}
.dot{width:6px;height:6px;border-radius:50%}
.st{display:flex;align-items:center;gap:6px;margin-top:12px;font-size:var(--text-xs);color:var(--color-muted-foreground)}
.ghost{position:absolute;left:50%;top:60px;width:262px;height:122px;margin-left:-131px;border-radius:var(--radius-sheet);border:1px dashed rgba(139,137,255,.45);transform-origin:50% 120%}
.segc{position:absolute;height:48px;border-radius:var(--radius-full);background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.08);display:flex}
.segc div{flex:1;display:flex;align-items:center;justify-content:center;font-size:var(--text-sm);font-weight:var(--font-weight-medium);position:relative;z-index:1}
.pill{position:absolute;top:3px;bottom:3px;border-radius:var(--radius-full);background:var(--color-primary);box-shadow:0 8px 30px -6px var(--color-primary)}
.desc{position:absolute;height:44px;overflow:hidden;font-size:var(--text-sm);color:var(--color-muted-foreground)}
.desc div{position:absolute;left:0;right:0}
.lab{position:absolute;left:0;top:0;height:36px;padding:0 14px;border-radius:var(--radius-lg);display:flex;align-items:center;gap:8px;font-size:var(--text-sm);font-weight:var(--font-weight-medium);border:1px solid}
.nt{position:absolute;left:20px;right:20px;top:40px;padding:12px 14px;border-radius:20px;background:rgba(39,39,42,.82);border:1px solid rgba(255,255,255,.08);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);display:flex;gap:12px;box-shadow:0 20px 40px -18px rgba(0,0,0,.8);transform-origin:50% 0}
.nt .ic{width:38px;height:38px;border-radius:10px;background:var(--color-primary);display:flex;align-items:center;justify-content:center;font-weight:var(--font-weight-bold);flex:none}
.nt small{display:flex;justify-content:space-between;font-size:var(--text-meta);color:var(--color-muted-foreground);letter-spacing:.04em}
.nt b{display:block;font-size:var(--text-sm);margin-top:2px}
.nt p{font-size:var(--text-dense);color:var(--color-muted-foreground)}
.trip{position:absolute;left:50%;top:10px;width:300px;height:330px;margin-left:-150px;border-radius:22px;overflow:hidden;border:1px solid rgba(255,255,255,.1)}
.sky{position:absolute;inset:0;background:linear-gradient(180deg,var(--color-label-violet) 0%,var(--color-label-pink) 45%,var(--color-label-orange) 75%,var(--color-label-amber) 100%)}
.sun{position:absolute;left:50%;top:150px;width:120px;height:120px;margin-left:-60px;border-radius:50%;background:var(--color-label-amber);box-shadow:0 0 80px 20px rgba(245,158,11,.6)}
.slat{position:absolute;top:0;bottom:0;background:var(--color-onb-stage);border-right:1px solid rgba(255,255,255,.08)}
.tag{position:absolute;left:14px;top:14px;height:28px;padding:0 12px;border-radius:var(--radius-full);background:rgba(7,7,12,.55);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);font-size:var(--text-xs);font-weight:var(--font-weight-medium);display:flex;align-items:center;gap:6px}
.cta{position:absolute;left:24px;right:24px;bottom:max(40px,calc(var(--sab) + 6px))}
.btn{height:54px;border-radius:var(--radius-xl);background:var(--color-foreground);color:var(--color-onb-stage);display:flex;align-items:center;justify-content:center;font-size:var(--text-base);font-weight:var(--font-weight-semibold);position:relative;overflow:hidden}
.btn i{position:absolute;top:0;bottom:0;width:80px;background:linear-gradient(90deg,transparent,rgba(97,95,255,.35),transparent)}
canvas{position:absolute;left:0;top:0;pointer-events:none}
.who{position:absolute;font-size:var(--text-meta);letter-spacing:.12em;color:var(--color-onb-glow);font-weight:var(--font-weight-semibold);display:flex;gap:8px}
#m-cap{position:absolute}.cap{position:absolute;left:0;right:0;font-size:22px;font-weight:var(--font-weight-semibold);letter-spacing:-.02em;line-height:1.3}
.cap span{opacity:.18}
.hl{position:absolute;left:0;top:0;height:30px;padding:0 12px;border-radius:15px;background:rgba(24,24,27,.95);border:1px solid rgba(255,255,255,.14);display:flex;align-items:center;gap:7px;font-size:var(--text-xs);font-weight:var(--font-weight-medium);white-space:nowrap;opacity:0}
.alt{position:absolute;font-size:var(--text-dense);color:var(--color-muted-foreground);line-height:20px;padding:0 4px}
#m-who{left:24px;top:462px}#m-cap{left:24px;right:24px;top:486px}#m-seg{left:24px;right:24px;top:580px}#m-desc{left:24px;right:24px;top:640px;text-align:center}#m-alt{left:50%;top:700px;transform:translateX(-50%)}
@media (min-width:800px) and (min-aspect-ratio:1/1){
.top{left:max(64px,var(--tl));right:64px;top:max(36px,calc(var(--sat) + 11px))}
.type{left:96px;top:220px;right:auto;width:900px}
.ln{font-size:var(--text-onb-kinetic-lg)}
.sub{font-size:var(--text-base);max-width:420px}
.small{font-size:var(--text-onb-display)}
.ln.s{font-size:var(--text-onb-display)}
.cols{position:static;margin-top:32px;gap:14px}
.cols div{font-size:var(--text-base);line-height:22px;gap:10px}
.cols b{width:70px}
.stage{transform:scale(1.45);transform-origin:50% 40%}
.stage{left:auto;right:80px;top:170px;width:560px;height:560px}
.card{top:150px}.ghost{top:150px}
.cta{left:96px;right:auto;width:300px;bottom:110px}
.trip{width:380px;height:440px;margin-left:-190px;top:40px}
.sun{top:210px}
.nt{left:60px;right:60px}
#m-who{left:96px;top:330px}#m-cap{left:96px;width:560px;right:auto;top:356px}#m-cap .cap{font-size:32px}#m-seg{left:96px;width:440px;right:auto;top:480px}#m-desc{left:96px;width:440px;right:auto;top:542px;text-align:left}#m-alt{left:420px;top:auto;bottom:127px;transform:none}
}
.build{position:absolute;z-index:6;left:50%;top:10px;transform:translateX(-50%);width:330px;max-width:62%;padding:8px 14px;border-radius:14px;border:1px solid rgba(255,255,255,.15);background:rgba(20,20,28,.88);color:#fafafa;font:500 12px/16px "Geist Variable",var(--font-geist-sans,"Geist"),-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;pointer-events:none}
.build>div{display:flex;align-items:center;gap:8px}.build p{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.build b{font-weight:400;color:rgba(255,255,255,.7);font-variant-numeric:tabular-nums}
.build u{display:block;height:6px;margin-top:6px;border-radius:99px;overflow:hidden;background:rgba(255,255,255,.1)}
.build u i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#7c7aff,#c4c3ff);transition:width .7s}
.build s{width:12px;height:12px;border-radius:50%;border:2px solid rgba(163,161,255,.3);border-top-color:#a3a1ff;animation:turn 1s linear infinite}
.build.ok{border-color:rgba(52,211,153,.4)}.build.ok s{border-color:#34d399;background:#34d399;animation:none}.build.ok b,.build.ok u{display:none}
@keyframes turn{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.build s{animation:none}}`

  const { steps, text: T } = init
  const STEPS: SceneStep[] = ['welcome', 'how', 'ace', 'labels', 'notifications', 'ready']
  const sc = (k: number) => STEPS.indexOf(steps[k])
  const LEVELS: SceneLevel[] = ['cautious', 'normal', 'full']
  const hasAce = steps.includes('ace')
  const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  const B = (attrs: string) => `role="button" tabindex="0" ${attrs}`

  const COLUMN = ['muted-foreground', 'info', 'warning', 'success']
  // The frame's markup, its copy from the app (translations, Ace's name).
  const title = (id: SceneStep, n: number) => {
    const ls = T.lines[id], sub = T.sub[id] ? `<p class="sub">${esc(T.sub[id]!)}</p>` : ''
    if (id === 'ace') return `<div class="sc" id="t${n}"><span class="ln s"><span class="small">${esc(ls[0])}<span class="glow">${esc(ls[1])}</span></span></span></div>`
    const big = id === 'welcome' || id === 'ready'
    return `<div class="sc" id="t${n}">${ls.map((l, i) => {
      const glow = i === ls.length - 1 ? ' glow' : ''
      return big ? `<span class="ln${glow}"><span>${esc(l)}</span></span>` : `<span class="ln s"><span class="small${glow}">${esc(l)}</span></span>`
    }).join('')}${sub}${id === 'how' ? `<div class="cols">${T.columns.map(([name, text], i) => `<div><i class="dot" style="background:var(--color-${COLUMN[i]})"></i><b>${esc(name)}</b><span>${esc(text)}</span></div>`).join('')}</div>` : ''}</div>`
  }
  const CARD = [['.75', '16', '-14', 'rgba(59,130,246,.15)', 'blue', 'success'], ['.55', '15', '11', 'rgba(236,72,153,.15)', 'pink', 'info'], ['.3', '14', '-3', 'rgba(245,158,11,.15)', 'amber', 'warning']]
  const NOTE = ['', 'background:var(--color-warning);color:var(--color-onb-stage)', 'background:var(--color-success)']
  const HL = ['teal', 'blue', 'amber']
  const initial = (T.ace.who || 'A').slice(0, 1)
  const MARKUP = `<div id="bg"><div class="blob" id="b1" style="width:420px;height:420px;background:var(--color-primary)"></div><div class="blob" id="b2" style="width:340px;height:340px;background:var(--color-label-violet)"></div><div class="blob" id="b3" style="width:300px;height:300px;background:var(--color-label-pink);opacity:.28"></div></div>
<div class="grain"></div>
<canvas id="c"></canvas>
<div class="top">${steps.map(() => '<div class="seg"><i></i></div>').join('')}<span class="skip" ${B('data-testid="onb-close"')}>${esc(T.skip)}</span></div>
<div class="type" aria-live="polite">${STEPS.map((id, i) => title(id, i + 1)).join('')}</div>
<div class="stage">
<div id="s2"><div class="ghost" id="gh"></div>${T.cards.map((c, i) => { const [z, w, a, bg, col, st] = CARD[i]; return `<div class="card" data-z="${z}" data-w="${w}" data-a="${a}"><span class="chip" style="background:${bg};color:var(--color-label-${col})"><i class="dot" style="background:var(--color-label-${col})"></i>${esc(c[0])}</span><b>${esc(c[1])}</b><p>${esc(c[2])}</p><div class="st"><i class="dot" style="background:var(--color-${st})"></i>${esc(c[3])}</div></div>` }).join('')}</div>
<div id="s4"></div>
<div id="s5">${T.notes.map((n, i) => `<div class="nt"><span class="ic"${NOTE[i] ? ` style="${NOTE[i]}"` : ''}>${i === 1 ? esc(initial) : 'A'}</span><div style="flex:1"><small><span>${esc(n[0])}</span><span>${esc(n[1])}</span></small><b>${esc(n[2])}</b><p>${esc(n[3])}</p></div></div>`).join('')}</div>
<div id="s6"><div class="trip"><div class="sky"></div><div class="sun" id="sun"></div>
<svg viewBox="0 0 300 330" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%"><path d="M0 250 L20 230 L40 236 L40 214 L62 204 L80 214 L80 196 L96 186 L112 196 L112 222 L136 214 L150 160 L164 214 L188 206 L188 186 L210 176 L230 190 L230 210 L256 202 L276 214 L300 206 L300 330 L0 330Z" fill="var(--color-onb-stage)" opacity=".92"/><path d="M0 290 Q150 262 300 284 L300 330 L0 330Z" fill="var(--color-onb-stage)"/></svg>
<span class="tag"><i class="dot" style="background:var(--color-label-blue)"></i>${esc(T.trip)}</span>
<div id="slats"></div></div></div>
</div>
<div id="ace"><div class="who" id="m-who"><span>${esc(T.ace.who)}</span><span id="mstate" style="color:var(--color-muted-foreground);font-weight:400;letter-spacing:.04em">${esc(T.ace.listening)}</span></div><div id="m-cap"></div>
<div class="segc" id="m-seg" role="radiogroup" aria-label="${esc(T.ace.caps[1])}"><i class="pill" id="pill"></i>${T.ace.levels.map((l, i) => `<div role="radio" data-testid="onb-autonomy-${LEVELS[i]}" data-i="${i}">${esc(l)}</div>`).join('')}</div>
<div class="desc" id="m-desc">${T.ace.descs.map((d, i) => `<div id="d${i + 1}">${esc(d)}</div>`).join('')}</div>
${T.ace.helpers.map((h, i) => `<div class="hl"><i class="dot" style="background:var(--color-label-${HL[i]})"></i>${esc(h)}</div>`).join('')}
<div class="hl"><i class="dot" style="background:var(--color-success)"></i>${esc(T.ace.done)}</div>
<span class="alt" id="m-alt" ${B('data-testid="onb-skip"')}>${esc(T.ace.without)}</span></div>
<div class="cta"><div class="btn" id="btn" ${B('data-testid="onb-next"')}><i id="sh"></i><span id="bl"></span></div></div>`

  const style = document.createElement('style')
  style.textContent = CSS
  const root = document.createElement('div')
  root.className = 'onb'
  root.innerHTML = MARKUP
  host.appendChild(style)
  host.appendChild(root)

  // Not scaled with the stage: it reads the same on every screen.
  const notice = document.createElement('div')
  function setBuild({ label, progress }: SceneBuild) {
    const percent = Math.floor(Math.min(1, Math.max(0, progress)) * 100)
    if (!notice.isConnected) {
      notice.innerHTML = '<div><s></s><p role="status"></p><b aria-hidden="true"></b></div><u role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></u>'
      host.appendChild(notice)
    }
    notice.className = percent < 100 ? 'build' : 'build ok'
    const text = notice.querySelector('p')!
    if (text.textContent !== label) text.textContent = label
    notice.querySelector('b')!.textContent = `${percent} %`
    notice.querySelector('u')!.setAttribute('aria-label', label)
    notice.querySelector('u')!.setAttribute('aria-valuenow', String(percent))
    notice.querySelector('u i')!.setAttribute('style', `width:${Math.max(3, percent)}%`)
  }
  if (init.build) setBuild(init.build)

  // ——— from here on the frame's script, with `t` (timeline) and `a` (wall time) split where they differ ———
  const $ = (s: string) => root.querySelector(s) as HTMLElement, $$ = (s: string) => [...root.querySelectorAll(s)] as HTMLElement[]
  const cl = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x), pr = (t: number, a: number, b: number) => cl((t - a) / (b - a)), lerp = (a: number, b: number, p: number) => a + (b - a) * p
  const eo = (x: number) => 1 - Math.pow(1 - x, 3), eio = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)
  function spr(t: number, z = 0.42, w = 13) { if (t <= 0) return 0; const d = w * Math.sqrt(1 - z * z); return 1 - Math.exp(-z * w * t) * (Math.cos(d * t) + (z * w / d) * Math.sin(d * t)) }
  function win(t: number, a: number, b: number, fi = 0.6, fo = 0.5) { return eo(pr(t, a, a + fi)) * (1 - eio(pr(t, b - fo, b))) }
  function S(el: HTMLElement | undefined, o: Record<string, string | number>) { if (el) for (const k in o) (el.style as unknown as Record<string, string | number>)[k] = o[k] }
  const tok = (n: string) => getComputedStyle(root).getPropertyValue(n).trim()
  const L = 39.2, SC = [[0, 5.6], [5.6, 11.2], [11.2, 23.2], [23.2, 28.4], [28.4, 33.6], [33.6, 39.2]]
  // Where each step stops: the moment its outro would begin (Ace: the autonomy choice, once the pill has settled).
  const HOLD = [5, 10.2, 17.7, 27.4, 32.6, 38]
  const CAPT = [[12.6, 15.1], [15.2, 18.2], [18.3, 23]]
  const CAPS = T.ace.caps.map((c, i) => [c, CAPT[i][0], CAPT[i][1]] as [string, number, number])
  const RM = init.reduced || matchMedia('(prefers-reduced-motion: reduce)').matches
  const cv = $('#c') as unknown as HTMLCanvasElement, ctx = cv.getContext('2d', { willReadFrequently: true })!, N = 900
  let PW = 0, PH = 0, PD = false, CHK: number[][] = [], G = { c: [0, 0], R: 0, hl: [[0, 0]], rh: 0 }
  let ps = 19; const prnd = () => (ps = (ps * 16807) % 2147483647) / 2147483647
  const P = [...Array(N)].map((_, i) => ({ sx: prnd(), sy: prnd(), d: prnd(), tw: prnd() * 6.28, s: 0.6 + prnd() * 1.3, g: i % 3, fy: 1 - (2 * (i + 0.5)) / N, fa: i * 2.39996 }))
  // The frame is drawn at its design size (390 × 844 phone, 1440 × 900 from 800 px on) and scaled to the window.
  function psize() {
    const W = innerWidth, H = innerHeight
    PD = W >= 800 && W >= H
    const k = PD ? Math.min(W / 1440, H / 900) : Math.min(W / 390, H / 844)
    PW = W / k; PH = H / k
    S(root, { width: PW + 'px', height: PH + 'px', transform: `scale(${k})` })
    root.style.setProperty('--sat', (init.insets.top + (init.build ? 58 : 0)) / k + 'px')
    root.style.setProperty('--sab', init.insets.bottom / k + 'px')
    root.style.setProperty('--tl', init.insets.left / k + 'px')
    const dpr = Math.min(2, devicePixelRatio || 1) * k; cv.width = PW * dpr; cv.height = PH * dpr; cv.style.width = PW + 'px'; cv.style.height = PH + 'px'
    const fx = PD ? PW / 1440 : PW / 390, fy = PD ? PH / 900 : PH / 844, K = Math.min(fx, fy), c = PD ? [1030 * fx, 450 * fy] : [195 * fx, 320 * fy], R = (PD ? 220 : 100) * K
    const hl = PD ? [[c[0] - R * 0.95, c[1] - R * 0.55], [c[0] + R * 0.95, c[1] - R * 0.45], [c[0], c[1] + R * 0.9]] : [[c[0] - 120 * K, c[1]], [c[0], c[1]], [c[0] + 120 * K, c[1]]]
    G = { c, R, hl, rh: R * (PD ? 0.36 : 0.32) }
    const o = document.createElement('canvas'), r = Math.round(R * 0.7); o.width = o.height = r * 2; const x = o.getContext('2d')!; x.strokeStyle = '#fff'; x.lineWidth = r * 0.26; x.lineCap = 'round'; x.lineJoin = 'round'; x.beginPath(); x.moveTo(r * 0.42, r * 1.05); x.lineTo(r * 0.85, r * 1.48); x.lineTo(r * 1.62, r * 0.58); x.stroke()
    const dt = x.getImageData(0, 0, r * 2, r * 2).data, pts: number[][] = []; for (let y = 0; y < r * 2; y += 2) for (let xx = 0; xx < r * 2; xx += 2) if (dt[(y * r * 2 + xx) * 4 + 3] > 128) pts.push([xx - r, y - r]); CHK = P.map((_, i) => pts[Math.floor((i * pts.length) / N)] || [0, 0])
  }
  psize()
  const sph = (p: (typeof P)[number], t: number, R: number, amp: number) => spherePoint(p.fy, p.fa, t, R, amp)
  const speaking = (t: number) => CAPS.reduce((m, [c, s]) => m + win(t, s + 0.3, s + 0.3 + c.split(' ').length * 0.24, 0.3, 0.3), 0)
  const col = [tok('--color-onb-glow'), tok('--color-foreground'), tok('--color-primary')], ok = tok('--color-success')
  function particles(t: number, a: number) {
    const ph = (2 * Math.PI * a) / L, sp = speaking(t), dpr = cv.width / PW; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, PW, PH)
    const { c, R, hl, rh } = G
    P.forEach((p, i) => {
      const d = p.d * 0.5, w = (x: number, y: number) => eio(pr(t, x + d, y + d))
      const X0 = p.sx * PW + Math.sin(ph + p.tw) * 14, Y0 = p.sy * PH + Math.cos(ph * 2 + p.tw) * 14
      const w1 = w(11.5, 13), w2 = w(18.8, 20), w3 = w(21, 22), w4 = w(22.4, 23.6)
      let [x, y, z] = sph(p, a, R, 0.05 * sp * (1 - w2)); x += c[0]; y += c[1]
      if (w2 > 0) { const h = hl[p.g], [hx, hy, cz] = sph(p, a * 1.8, rh, 0.08 * win(t, 20, 21)); x = lerp(x, h[0] + hx, w2); y = lerp(y, h[1] + hy, w2); z = lerp(z, cz, w2) }
      if (w3 > 0) { const k = CHK[i]; x = lerp(x, c[0] + k[0], w3); y = lerp(y, c[1] + k[1], w3); z = lerp(z, 1, w3) }
      const g = hasAce ? w1 * (1 - w4) : 0; x = lerp(X0, x, g); y = lerp(Y0, y, g); const fr = (z + 1) / 2
      ctx.globalAlpha = lerp(0.1 + 0.25 * Math.sin(a * 2 + p.tw) ** 2, 0.25 + 0.75 * fr, g); ctx.fillStyle = hasAce && w3 * (1 - w4) > 0.5 ? ok : col[p.g]
      ctx.beginPath(); ctx.arc(x, y, p.s * lerp(0.9, 0.7 + fr * 0.9, g), 0, 6.283); ctx.fill()
    })
    const sl = eio(pr(t, 19, 20)) * (1 - eio(pr(t, 20.8, 21.4)))
    if (sl > 0.05) { ctx.strokeStyle = col[0]; ctx.lineWidth = 1; hl.forEach((o, k) => { const n = hl[(k + 1) % 3]; if (!PD && k == 2) return; ctx.globalAlpha = 0.25 * sl; ctx.beginPath(); ctx.moveTo(o[0], o[1]); ctx.lineTo(n[0], n[1]); ctx.stroke(); const q = (a * 0.7 + k / 3) % 1; ctx.globalAlpha = sl; ctx.fillStyle = col[1]; ctx.beginPath(); ctx.arc(lerp(o[0], n[0], q), lerp(o[1], n[1], q), 2.5, 0, 6.283); ctx.fill() }) }
    ctx.globalAlpha = 1
  }
  CAPS.forEach(([c]) => { const d = document.createElement('div'); d.className = 'cap'; d.innerHTML = c.split(' ').map((w) => `<span>${esc(w)}</span>`).join(' '); $('#m-cap').appendChild(d) })

  // Ace's autonomy: the frame moves the pill from Vorsichtig to Normal; here from Vorsichtig to the saved level,
  // and on a tap from the old to the new one, with the same curves.
  let sel = LEVELS.indexOf(init.level), pick: { from: number; to: number; at: number } | null = null
  function ace(t: number, a: number) {
    const [a3, b3] = SC[2], v = win(t, a3 + 0.3, b3, 0.4, 0.5); S($('#ace'), { opacity: v, visibility: v > 0 ? 'visible' : 'hidden' })
    $$('#m-cap .cap').forEach((c, i) => { const [, s, e] = CAPS[i]; S(c, { opacity: win(t, s, e, 0.4, 0.4), transform: `translateY(${(1 - eo(pr(t, s, s + 0.5))) * 12}px)` }); ([...c.children] as HTMLElement[]).forEach((w, j) => (w.style.opacity = String(0.18 + 0.82 * eo(pr(t, s + 0.3 + j * 0.24, s + 0.55 + j * 0.24))))) })
    $('#mstate').textContent = speaking(t) > 0.5 ? T.ace.speaking : T.ace.listening
    const sv = win(t, 15.8, 18.2, 0.4, 0.5), sp = spr(t - 15.8, 0.6, 12); S($('#m-seg'), { opacity: sv, transform: `translateY(${(1 - sp) * 16}px)` }); S($('#m-desc'), { opacity: sv }); S($('#m-alt'), { opacity: sv, pointerEvents: sv > 0.5 ? 'auto' : 'none' })
    const ws = $('#m-seg').clientWidth / 3
    let from = 0, to = sel, mm = pr(t, 16.8, 17.7), sw = eio(pr(t, 17, 17.6))
    if (pick) { from = pick.from; to = pick.to; mm = RM ? 1 : pr(a, pick.at, pick.at + 0.9); sw = RM ? 1 : eio(pr(a, pick.at + 0.2, pick.at + 0.8)) }
    const ld = eio(cl(mm * 1.35)), tr = eio(cl(mm * 1.35 - 0.35)), L1 = 3 + ws * lerp(from, to, ld), L0 = 3 + ws * lerp(from, to, tr); S($('#pill'), { left: Math.min(L0, L1) + 'px', width: ws - 6 + Math.abs(L1 - L0) + 'px' })
    const dir = to < from ? -1 : 1
    $$('#m-desc div').forEach((d, i) => S(d, from === to ? { transform: 'none', opacity: i === to ? 1 : 0 } : i === to ? { transform: `translateX(${(1 - sw) * 30 * dir}px)`, opacity: sw } : i === from ? { transform: `translateX(${-sw * 30 * dir}px)`, opacity: 1 - sw } : { opacity: 0 }))
    $$('#m-seg div').forEach((e, i) => { S(e, { color: i == (sw > 0.5 ? to : from) ? 'var(--color-primary-foreground)' : 'var(--color-muted-foreground)' }); e.setAttribute('aria-checked', String(i === sel)); e.tabIndex = i === sel ? 0 : -1 })
    const { c, hl, rh, R } = G, lab = $$('#ace .hl')
    hl.forEach((h, k) => { const p = spr(t - 19.9 - k * 0.12, 0.6, 12) * (1 - eio(pr(t, 20.7, 21.2))); S(lab[k], { left: h[0] + 'px', top: h[1] + rh + 14 + 'px', opacity: cl(p), transform: `translateX(-50%) scale(${0.8 + 0.2 * p})` }) })
    const f = spr(t - 22, 0.6, 12) * (1 - eio(pr(t, 22.5, 23))); S(lab[3], { left: c[0] + 'px', top: c[1] + R * 0.75 + 10 + 'px', opacity: cl(f), transform: `translateX(-50%) scale(${0.8 + 0.2 * f})` })
  }
  const labs = ['blue', 'amber', 'teal', 'pink', 'green', 'violet'].map((c, i) => [T.labels[i], c])
  const s4 = $('#s4'); labs.forEach(([n, c]) => { const d = document.createElement('div'); d.className = 'lab'; d.style.cssText = `color:var(--color-label-${c});background:color-mix(in srgb,var(--color-label-${c}) 14%,transparent);border-color:color-mix(in srgb,var(--color-label-${c}) 35%,transparent)`; d.innerHTML = `<i class="dot" style="background:var(--color-label-${c})"></i>${esc(n)}`; s4.appendChild(d) })
  const sl = $('#slats'); for (let i = 0; i < 7; i++) { const d = document.createElement('div'); d.className = 'slat'; sl.appendChild(d) }
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const scat = labs.map(() => [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 60 - 30])
  function lines(el: string, t: number, a: number, b: number) { const sp = $$('#' + el + ' .ln>span'); sp.forEach((s, i) => { const p = spr(t - a - 0.12 * i, 0.6, 11), q = eio(pr(t, b - 0.6 + i * 0.06, b - 0.1 + i * 0.06)); S(s, { transform: `translateY(${(1 - p) * 110 - q * 110}%)` }) }); const sub = $('#' + el + ' .sub'); if (sub) S(sub, { opacity: win(t, a + 0.5, b, 0.6, 0.45), transform: `translateY(${(1 - eo(pr(t, a + 0.5, a + 1.1))) * 10}px)` }); S($('#' + el), { visibility: t >= a - 0.01 && t <= b ? 'visible' : 'hidden' }) }
  function draw(t: number, a: number) {
    const W = PW, D = PD, ph = (2 * Math.PI * a) / L; particles(t, a)
    S($('#b1'), { transform: `translate(${W * 0.15 + Math.sin(ph) * 60}px,${(D ? 120 : 420) + Math.cos(ph * 2) * 50}px)` })
    S($('#b2'), { transform: `translate(${W * 0.45 + Math.cos(ph) * 80}px,${(D ? 420 : 560) + Math.sin(ph * 3) * 40}px)` })
    S($('#b3'), { transform: `translate(${W * 0.05 + Math.sin(ph * 2) * 70}px,${(D ? 560 : 240) + Math.cos(ph) * 60}px)` })
    $$('.seg i').forEach((e, i) => S(e, { width: cl(pr(t, SC[sc(i)][0], SC[sc(i)][1] - 0.4)) * 100 + '%' }))
    SC.forEach((s, i) => lines('t' + (i + 1), t, s[0] + 0.15, s[1]))
    const [a2, b2] = SC[1], v2 = win(t, a2, b2, 0.3, 0.5); S($('#s2'), { opacity: v2 })
    $$('#s2 .card').forEach((c, i) => { const z = +c.dataset.z!, w = +c.dataset.w!, ang = +c.dataset.a!; const st = a2 + 0.5 + (2 - i) * 0.06; const p = spr(t - st, z, w); const back = eio(pr(t, b2 - 1, b2 - 0.2)); const ap = lerp(p, 0, back); const rise = eo(pr(t, a2, a2 + 0.6)); S(c, { transform: `translateY(${(1 - rise) * 80 + (2 - i) * -6}px) rotate(${-4 + (ang + 4) * ap}deg) translateX(${(i - 1) * ap * (D ? 70 : 34)}px)`, zIndex: i }) })
    S($('#gh'), { opacity: pr(t, a2 + 0.9, a2 + 1.4) * (1 - pr(t, b2 - 1, b2 - 0.6)), transform: 'rotate(-3deg)' })
    $$('.cols>div').forEach((e, i) => S(e, { opacity: win(t, a2 + 0.9 + i * 0.12, b2, 0.5, 0.45) }))
    ace(t, a)
    const [a4, b4] = SC[3], v4 = win(t, a4, b4, 0.2, 0.5); S(s4, { opacity: v4 }); const sw4 = $('.stage').clientWidth
    $$('#s4 .lab').forEach((e, i) => { const col = i % 2, row = Math.floor(i / 2); const tx = sw4 / 2 + (col ? 8 : -8) - (col ? 0 : e.offsetWidth) + (row % 2 ? 18 : -18), ty = (D ? 190 : 70) + row * 52; const sx = sw4 / 2 + scat[i][0] * sw4 * 0.7, sy = ty + scat[i][1] * 260; const p = spr(t - a4 - 0.25 - i * 0.09, 0.55, 12), q = eio(pr(t, b4 - 1, b4 - 0.3)); const pp = lerp(p, 0, q); const arc = Math.sin(cl(pp) * Math.PI) * -40; S(e, { transform: `translate(${lerp(sx, tx, pp)}px,${lerp(sy, ty, pp) + arc}px) rotate(${scat[i][2] * (1 - pp)}deg)`, opacity: cl(pp * 2) }) })
    const [a5, b5] = SC[4]; S($('#s5'), { opacity: win(t, a5, b5, 0.2, 0.5) })
    $$('#s5 .nt').forEach((e, i, all) => { const p = spr(t - a5 - 0.4 - i * 0.7, 0.5, 12); let push = 0; for (let j = i + 1; j < all.length; j++) push += spr(t - a5 - 0.4 - j * 0.7, 0.6, 12); const q = eio(pr(t, b5 - 1, b5 - 0.4)); S(e, { transform: `translateY(${(1 - p) * -160 + push * (D ? 96 : 84) * (1 - q) + (D ? 120 : 0)}px) scale(${1 - push * 0.04})`, opacity: cl(p) * (1 - q) * (1 - push * 0.25) }) })
    const [a6, b6] = SC[5]; S($('#s6'), { opacity: win(t, a6, b6, 0.2, 0.5) })
    $$('.slat').forEach((e, i) => { const w = 100 / 7; const p = eio(pr(t, a6 + 0.4 + i * 0.12, a6 + 1.1 + i * 0.12)) * (1 - eio(pr(t, b6 - 1.2 + i * 0.05, b6 - 0.6 + i * 0.05))); S(e, { left: i * w + (w / 2) * p + '%', width: w * (1 - p) + '%', opacity: p > 0.98 ? 0 : 1 }) })
    S($('#sun'), { transform: `translateY(${-30 * eo(pr(t, a6 + 0.8, a6 + 3))}px)` })
    S($('#sh'), { left: ((a * 0.45) % 1) * 140 - 40 + '%' })
    let j = 0; while (j < steps.length - 1 && t >= SC[sc(j + 1)][0]) j++
    const label = T.cta[steps[j]]; if ($('#bl').textContent !== label) $('#bl').textContent = label
  }

  // ——— the steps: play to a hold point, wait for the app, then the outro and the next intro ———
  let k = 0, t = SC[sc(0)][0], a = t, waiting = false, frozen = false, raf = 0, last = 0
  /** [from, to, speed] pieces of the timeline still to play. */
  let path: number[][] = [[t, HOLD[sc(0)], 1]]
  function play(dt: number) {
    while (dt > 0 && path.length) {
      const [from, to, v] = path[0]
      if (t < from || t > to) t = from
      const need = (to - t) / v
      if (dt < need) { t += dt * v; return }
      t = to; dt -= need; path.shift()
    }
  }
  function frame(n: number) {
    const dt = last ? Math.min(0.1, (n - last) / 1000) : 0
    last = n
    if (!frozen) { a += dt; play(dt) }
    draw(t, a)
    raf = requestAnimationFrame(frame)
  }
  const jump = () => { if (path.length) t = path[path.length - 1][1]; path = []; a = t; draw(t, a) }
  // Taps count once the step's own intro has begun, and not while the app is busy with the last one.
  const ready = () => !waiting && t >= SC[sc(k)][0] - 0.01
  const on = (q: string, fn: (e: HTMLElement) => void) => $$(q).forEach((e) => {
    e.addEventListener('click', () => fn(e))
    e.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fn(e) } })
  })
  on('#btn', () => { if (ready()) { waiting = true; send({ type: 'next', step: steps[k] }) } })
  on('#m-alt', () => { if (ready() && steps[k] === 'ace') { waiting = true; send({ type: 'without' }) } })
  on('.skip', () => send({ type: 'skip' }))
  const choose = (i: number) => {
    if (waiting || steps[k] !== 'ace' || t < 15.8 || i === sel) return
    pick = { from: sel, to: i, at: a }; sel = i
    send({ type: 'pick', level: LEVELS[i] })
    draw(t, a)
  }
  on('#m-seg div', (e) => choose(Number(e.dataset.i)))
  // A radio group is one stop for the Tab key, the arrows choose in it.
  $('#m-seg').addEventListener('keydown', (ev) => {
    const step = ['ArrowRight', 'ArrowDown'].includes(ev.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(ev.key) ? 2 : 0
    if (!step) return
    ev.preventDefault()
    choose((sel + step) % 3)
    $$('#m-seg div')[sel].focus()
  })
  const onResize = () => { psize(); draw(t, a) }
  addEventListener('resize', onResize)
  draw(t, a)
  if (RM) jump()
  else {
    const go = () => { if (raf >= 0) raf = requestAnimationFrame(frame) }
    if (document.fonts?.ready) document.fonts.ready.then(go)
    else go()
  }

  return {
    setBuild,
    advance() {
      waiting = false
      if (k >= steps.length - 1) return
      const cur = sc(k), next = sc(k + 1)
      k++
      // Tapped during the intro: the rest of it at triple speed, then the frame's outro and the next intro.
      path = [...(t < HOLD[cur] ? [[t, HOLD[cur], 3]] : []), [Math.max(t, HOLD[cur]), SC[cur][1], 1], [SC[next][0], HOLD[next], 1]]
      if (RM) jump()
    },
    /** The frame's window.seek(t) for screenshots and tests: one moment of the timeline, everything still. */
    seek(T: number) { frozen = true; path = []; t = a = T; draw(t, a) },
    destroy() { cancelAnimationFrame(raf); raf = -1; removeEventListener('resize', onResize); style.remove(); root.remove(); notice.remove() },
  }
}
