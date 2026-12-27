"use client"

import type { Autonomy, BoxProgress } from "@workspace/cloud-contract"
import { AceScene } from "@workspace/ui/composites/stage/ace-scene"
import { useRouter } from "next/navigation"
import { useQueryState } from "nuqs"
import { useEffect, useRef, useState } from "react"
import { PageError, PageLoading } from "@/components/loading"
import { loginHere } from "@/lib/auth"
import { isPaid, useBuild } from "@/lib/boxes"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { language, t } from "@/lib/i18n"
import { useConfig } from "@/lib/use-config"
import {
  betterPage,
  buildShare,
  isOpen,
  SLOW_AFTER,
  tabTitle,
  useNow,
} from "../boxes/provisioning/build"
import { NotifyWhenReady } from "../boxes/provisioning/notify-when-ready"
import { INTRO, introStep, saveIntroAutonomy, saveIntroStep } from "./intro-step"
import { Waiting } from "./waiting"

/** Meets Ace while the box is built: the introduction, then the wait, then the chat in the box. */
export function MeetPage() {
  const router = useRouter()
  const [id] = useQueryState("id")
  const journey = useConfig()?.journey
  const build = useBuild(id)
  const signedOut = build.isError && isUnauthorized(build.error)

  const elsewhere = !id
    ? "/boxes"
    : signedOut
      ? loginHere()
      : journey === false || (build.data && !isMeeting(build.data))
        ? `/boxes/provisioning?id=${encodeURIComponent(id)}`
        : null
  useEffect(() => {
    if (elsewhere) router.replace(elsewhere)
  }, [elsewhere, router])

  const title = build.data && !elsewhere ? tabTitle(build.data) : null
  useEffect(() => {
    if (title) document.title = title
  }, [title])

  if (build.isLoadingError && !signedOut)
    return (
      <PageError message={errorMessage(build.error)} onRetry={() => build.refetch()} boxesLink />
    )
  if (!build.data || !journey || elsewhere)
    return (
      <>
        <h1 className="sr-only">{t("Meet Ace")}</h1>
        <PageLoading label={t("Loading your box")} />
      </>
    )
  return <Meet key={build.data.box.id} progress={build.data} offline={build.isError} />
}

/** The build page shows everything else: a missing payment, a failed build, a finished setup. */
const isMeeting = ({ box }: BoxProgress) =>
  isPaid(box.subscription) &&
  box.state !== "failed" &&
  !box.setup.onboardingComplete &&
  betterPage(box) === null

function Meet({ progress, offline }: { progress: BoxProgress; offline: boolean }) {
  const { box, steps } = progress
  const [step, setStep] = useState(() => introStep(box.id))
  // What the introduction shows as chosen at first.
  const level = useRef<Autonomy>("normal")
  const [openedAt] = useState(() => Date.now())
  const now = useNow()
  const ready = isOpen(box)
  const startedAt = steps.find((s) => s.id === "server")?.at
  const elapsed = (now - (startedAt ? new Date(startedAt).getTime() : openedAt)) / 1000
  const slow = !ready && (elapsed > SLOW_AFTER || box.error !== null)
  const intro = step < INTRO.length

  function seen(count: number) {
    saveIntroStep(box.id, count)
    setStep(count)
  }

  return (
    <>
      {intro ? (
        <>
          <h1 className="sr-only">{t("Meet Ace")}</h1>
          <AceScene
            language={language()}
            steps={INTRO.slice(step)}
            build={{
              label: ready
                ? t("Your Agentbox is ready")
                : slow
                  ? t("Taking a bit longer")
                  : t("Setting up your Agentbox"),
              progress: buildShare(progress, now),
            }}
            onEvent={(event) => {
              if (event.type === "pick") level.current = event.level
              if (event.type === "next" && event.step === "ace")
                saveIntroAutonomy(box.id, level.current)
              if (event.type === "next") seen(INTRO.indexOf(event.step) + 1)
              if (event.type === "without") {
                saveIntroAutonomy(box.id, "off")
                seen(INTRO.indexOf("ace") + 1)
              }
              if (event.type === "skip") seen(INTRO.length)
            }}
          />
        </>
      ) : (
        <Waiting progress={progress} slow={slow} offline={offline} />
      )}
      {/* Mounted during the introduction too: it speaks up when the build ends. */}
      <div className={intro ? "hidden" : "pb-10 text-center text-[13px] text-white/70"}>
        <NotifyWhenReady box={box} building={!ready} />
      </div>
    </>
  )
}
