"use client"

import type { Box } from "@workspace/cloud-contract"
import { useEffect, useRef, useState } from "react"
import { TextButton } from "@/components/text-button"
import { t } from "@/lib/i18n"

/** Chrome on Android only allows notifications from a service worker. */
const supported = () => typeof Notification !== "undefined" && !/Android/.test(navigator.userAgent)

/** A browser notification when the build ends, for whoever asks for it. Survives a reload. */
export function NotifyWhenReady({ box, building }: { box: Box; building: boolean }) {
  const key = `ab_notify_${box.id}`
  const [permission, setPermission] = useState(() =>
    supported() ? Notification.permission : "denied",
  )
  const [refused, setRefused] = useState(false)
  const [wanted, setWanted] = useState(() => remembered(key))
  const wasBuilding = useRef(false)

  useEffect(() => {
    const ended = wasBuilding.current && !building
    wasBuilding.current = building
    if (!ended || !wanted || permission !== "granted") return
    const note = new Notification(
      box.state === "ready"
        ? t("{name} is ready", { name: box.name })
        : t("The build of {name} stopped", { name: box.name }),
      { body: t("Go back to Agentbox to continue.") },
    )
    note.onclick = () => {
      window.focus()
      note.close()
    }
  }, [building, wanted, permission, box.state, box.name])

  async function ask() {
    const answer = await Notification.requestPermission()
    setPermission(answer)
    setRefused(answer === "denied")
    if (answer !== "granted") return
    setWanted(true)
    remember(key)
  }

  if (!building || (permission === "denied" && !refused)) return null
  return (
    <div role="status">
      {refused ? (
        t("Notifications are blocked in this browser.")
      ) : wanted && permission === "granted" ? (
        t("We notify you here when it is ready. Keep this tab open.")
      ) : (
        <TextButton className="text-brand-ink" onClick={ask}>
          {t("Notify me when it is ready")}
        </TextButton>
      )}
    </div>
  )
}

function remembered(key: string) {
  try {
    return sessionStorage.getItem(key) !== null
  } catch {
    return false
  }
}

function remember(key: string) {
  try {
    sessionStorage.setItem(key, "1")
  } catch {}
}
