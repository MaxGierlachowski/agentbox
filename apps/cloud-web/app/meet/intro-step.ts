import type { Autonomy } from "@workspace/cloud-contract"
import type { AceScene } from "@workspace/ui/composites/stage/ace-scene"
import type { ComponentProps } from "react"

export const INTRO: ComponentProps<typeof AceScene>["steps"] = [
  "welcome",
  "how",
  "ace",
  "labels",
  "notifications",
]

const key = (boxId: string) => `ab_intro_${boxId}`

/** How many steps of the introduction this browser has seen, so a reload goes on where it stopped. */
export function introStep(boxId: string) {
  try {
    return Number(localStorage.getItem(key(boxId))) || 0
  } catch {
    return 0
  }
}

export const introSeen = (boxId: string) => introStep(boxId) >= INTRO.length

export function saveIntroStep(boxId: string, step: number) {
  try {
    localStorage.setItem(key(boxId), String(step))
  } catch {}
}

const LEVELS: Autonomy[] = ["cautious", "normal", "full"]
const levelKey = (boxId: string) => `ab_autonomy_${boxId}`

/** How much Ace may decide alone, as answered in the introduction. The chat asks to confirm it. */
export function introAutonomy(boxId: string) {
  try {
    const saved = localStorage.getItem(levelKey(boxId))
    return LEVELS.find((level) => level === saved)
  } catch {
    return undefined
  }
}

export function saveIntroAutonomy(boxId: string, level: Autonomy) {
  try {
    localStorage.setItem(levelKey(boxId), level)
  } catch {}
}
