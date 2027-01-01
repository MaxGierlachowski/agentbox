import { describe, expect, test } from "bun:test"
import { clampView, panBy, reveal, startView, toScreen, zoomAt } from "./view"

const screen = { width: 1600, height: 900 }
const phone = { width: 390, height: 844 }
const landscape = { width: 844, height: 390 }

describe("the view of a phone on the box's screen", () => {
  test("starts readable in the top left corner", () => {
    const view = startView(screen, phone)
    expect(view.scale).toBeCloseTo(0.65)
    expect(view.x).toBe(0)
    // The screen is lower than the phone: at the top, the room below is for the buttons.
    expect(view.y).toBe(0)
    expect(startView(screen, landscape)).toEqual({ x: 0, y: 0, scale: 844 / 600 })
  })

  test("zooms out to the whole screen at most and in to twice its size", () => {
    const start = startView(screen, phone)
    const out = zoomAt(start, 0.01, { x: 100, y: 100 }, screen, phone)
    expect(out.scale).toBeCloseTo(390 / 1600)
    expect(out.x).toBeCloseTo(0)
    expect(zoomAt(start, 100, { x: 100, y: 100 }, screen, phone).scale).toBe(2)
  })

  test("keeps the pixel between the fingers under them while zooming", () => {
    const start = clampView({ x: -200, y: -100, scale: 1 }, screen, phone)
    const fingers = { x: 200, y: 300 }
    const before = toScreen(start, fingers)
    const zoomed = zoomAt(start, 1.5, fingers, screen, phone)
    const after = toScreen(zoomed, fingers)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
  })

  test("a tap lands on the pixel under the finger at every zoom", () => {
    for (const scale of [390 / 1600, 0.65, 1, 2]) {
      const view = clampView({ x: -321, y: -123, scale }, screen, phone)
      const pixel = { x: 812, y: 455 }
      const finger = { x: view.x + pixel.x * scale, y: view.y + pixel.y * scale }
      const hit = toScreen(view, finger)
      expect(hit.x).toBeCloseTo(pixel.x)
      expect(hit.y).toBeCloseTo(pixel.y)
    }
  })

  test("moves with the finger and hands on what the screen's edge stops", () => {
    const view = clampView({ x: -100, y: 0, scale: 1 }, screen, phone)
    const { view: moved, rest } = panBy(view, 60, -50, screen, phone)
    expect(moved.x).toBe(-40)
    // 900 px at scale 1 are higher than the phone: moving up is possible.
    expect(moved.y).toBe(-50)
    expect(rest).toEqual({ x: 0, y: 0 })
    const edge = panBy(moved, 100, 0, screen, phone)
    expect(edge.view.x).toBe(0)
    expect(edge.rest.x).toBe(60)
    // A screen lower than the phone cannot move up and down: the finger scrolls the page on the box.
    const low = startView(screen, phone)
    expect(panBy(low, 0, -80, screen, phone).rest.y).toBe(-80)
  })

  test("brings the field typed in above the keyboard", () => {
    const view = clampView({ x: 0, y: 0, scale: 1 }, screen, phone)
    const field = { x: 200, y: 700 }
    const keyboard = { width: 390, height: 400 }
    const shown = reveal(view, field, screen, keyboard)
    const y = shown.y + field.y * shown.scale
    expect(y).toBeGreaterThan(0)
    expect(y).toBeLessThan(400)
    // A field already in sight stays where it is, one under the buttons does not.
    expect(reveal(view, { x: 200, y: 100 }, screen, keyboard)).toEqual(view)
    expect(reveal(view, { x: 200, y: 360 }, screen, keyboard).y).toBeLessThan(0)
  })
})
