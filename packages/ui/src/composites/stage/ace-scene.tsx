"use client"

import {
  mountScene,
  type Scene,
  type SceneBuild,
  type SceneEvent,
  type SceneStep,
} from "@workspace/ace/scene"
import { SCENE_EN } from "@workspace/ace/scene-en"
import { sceneText } from "@workspace/ace/scene-text"
import { useEffect, useEffectEvent, useRef } from "react"

/** The words are written in German, so they need no translation. */
const german = (text: string, values: Record<string, string | number> = {}) =>
  text.replace(/\{(\w+)\}/g, (_, name) => String(values[name]))

/**
 * The introduction to Ace over the whole window, in a shadow root (its class names stay its own).
 * It plays a step and holds; every "next" but the last moves on by itself. `build` shows how far the
 * Agentbox is, above the steps.
 */
export function AceScene({
  steps,
  build,
  language = "en",
  onEvent,
}: {
  /** Read once, when the scene starts. */
  steps: SceneStep[]
  build?: SceneBuild
  language?: "en" | "de"
  onEvent: (event: SceneEvent) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<Scene>(null)
  const send = useEffectEvent((event: SceneEvent) => {
    onEvent(event)
    if (event.type === "next" || event.type === "without") scene.current?.advance()
  })
  const start = useEffectEvent((root: ShadowRoot) =>
    mountScene(
      root,
      {
        steps,
        build,
        level: "normal",
        text: language === "de" ? sceneText("Ace", german) : SCENE_EN,
        insets: { top: 0, bottom: 0, left: 0 },
        reduced: false, // the scene asks the browser itself
      },
      send,
    ),
  )

  useEffect(() => {
    const el = host.current
    if (!el) return
    const mounted = start(el.shadowRoot ?? el.attachShadow({ mode: "open" }))
    scene.current = mounted
    return () => {
      mounted.destroy()
      scene.current = null
    }
  }, [])

  const { label, progress } = build ?? {}
  useEffect(() => {
    if (label !== undefined && progress !== undefined) scene.current?.setBuild({ label, progress })
  }, [label, progress])

  return <div ref={host} data-slot="ace-scene" className="fixed inset-0 bg-[#07070c]" />
}
