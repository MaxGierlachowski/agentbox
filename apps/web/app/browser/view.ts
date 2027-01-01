/**
 * The part of the box's screen a phone shows. The screen stays as it is (stage.ts), the phone only moves and scales its
 * picture: `x` and `y` are where the screen's top left corner is in the window, `scale` how big it is drawn.
 */
export type View = { x: number; y: number; scale: number }
export type Size = { width: number; height: number }
export type Point = { x: number; y: number }

/** So many of the screen's pixels fit the phone's width at the start: text of 16 px is then about 10 px. */
const READABLE_WIDTH = 600
const MAX_SCALE = 2

/** The whole screen fits, smaller never helps. */
const minScale = (screen: Size, area: Size) =>
  Math.min(area.width / screen.width, area.height / screen.height)

const clampScale = (scale: number, screen: Size, area: Size) =>
  Math.min(Math.max(scale, minScale(screen, area)), Math.max(MAX_SCALE, minScale(screen, area)))

/** Where the picture may be on one axis: at `rest` while it is smaller than the window, else without a gap. */
const clampAxis = (at: number, content: number, room: number, rest: number) =>
  content <= room ? rest : Math.min(0, Math.max(room - content, at))

export function clampView(view: View, screen: Size, area: Size): View {
  const scale = clampScale(view.scale, screen, area)
  return {
    scale,
    // Centred across; at the top, so what is left below is room for the buttons.
    x: clampAxis(view.x, screen.width * scale, area.width, (area.width - screen.width * scale) / 2),
    y: clampAxis(view.y, screen.height * scale, area.height, 0),
  }
}

/** Readable text, the top left corner of the screen: there are the tabs and the address bar. */
export const startView = (screen: Size, area: Size) =>
  clampView({ x: 0, y: 0, scale: area.width / READABLE_WIDTH }, screen, area)

/** Scales by `factor` and keeps the screen's pixel under `at` where it is, as fingers expect of a pinch. */
export function zoomAt(view: View, factor: number, at: Point, screen: Size, area: Size): View {
  const scale = clampScale(view.scale * factor, screen, area)
  const ratio = scale / view.scale
  return clampView(
    { scale, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio },
    screen,
    area,
  )
}

/**
 * Moves the picture with a finger. What it cannot move, because the screen's edge is already there, is `rest`: that
 * scrolls the page on the box instead.
 */
export function panBy(view: View, dx: number, dy: number, screen: Size, area: Size) {
  const moved = clampView({ ...view, x: view.x + dx, y: view.y + dy }, screen, area)
  return { view: moved, rest: { x: dx - (moved.x - view.x), y: dy - (moved.y - view.y) } }
}

/** The screen's pixel under a point of the window. */
export const toScreen = (view: View, at: Point): Point => ({
  x: (at.x - view.x) / view.scale,
  y: (at.y - view.y) / view.scale,
})

/**
 * Moves a pixel of the screen into the window when it is outside, for the field somebody types in once the on-screen
 * keyboard took half of the window, or under the buttons above it. It then sits at a third of the height, with some of
 * the page above it.
 */
export function reveal(view: View, pixel: Point, screen: Size, area: Size): View {
  const x = view.x + pixel.x * view.scale
  const y = view.y + pixel.y * view.scale
  const margin = 24
  // The buttons take the lower corner.
  const below = 96
  const inside = (at: number, room: number, end: number) => at >= margin && at <= room - end
  return clampView(
    {
      scale: view.scale,
      x: inside(x, area.width, margin) ? view.x : area.width / 2 - pixel.x * view.scale,
      y: inside(y, area.height, below) ? view.y : area.height / 3 - pixel.y * view.scale,
    },
    screen,
    area,
  )
}
