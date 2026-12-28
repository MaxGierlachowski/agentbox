/** How wide the box's screen always is: pages look the same for every viewer, and for the agents. */
const WIDTH = 1600
const MIN_HEIGHT = 700
const MAX_HEIGHT = 1400

/**
 * The frame has the size of the box's screen and is scaled to the window, so the screen takes the window's shape and
 * the pointer lands where it is. Only a window of an extreme shape leaves bars.
 */
export function stageFor(width: number, height: number) {
  // KasmVNC knows only even heights.
  const wanted = 2 * Math.ceil((height * WIDTH) / width / 2)
  const screen = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, wanted))
  // By the width while nothing is cut off, the odd pixel aside.
  const scale = screen <= wanted ? width / WIDTH : height / screen
  return {
    position: "absolute" as const,
    width: WIDTH,
    height: screen,
    left: (width - WIDTH * scale) / 2,
    top: Math.max(0, (height - screen * scale) / 2),
    transformOrigin: "0 0",
    transform: `scale(${scale})`,
  }
}
