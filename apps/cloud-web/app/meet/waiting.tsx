"use client"

import { useMutation } from "@tanstack/react-query"
import type { BoxProgress } from "@workspace/cloud-contract"
import { AceSphere } from "@workspace/ui/composites/stage/ace-sphere"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { Notice } from "@/components/field"
import { ConnectionLost } from "@/components/loading"
import { timeLeft } from "@/lib/boxes"
import { SUPPORT_URL } from "@/lib/constants"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { client } from "@/lib/orpc"
import { useConfig } from "@/lib/use-config"
import { buildShare, isOpen, useNow } from "../boxes/provisioning/build"
import { BuildBar, StepIcon } from "../boxes/provisioning/parts"
import { introAutonomy } from "./intro-step"

/** How long "Ace is here" stands before the chat opens, in ms. */
const GREETING = 1_400

const TASKS = {
  server: ["Getting your own private computer", "Your private computer is reserved"],
  boot: ["Switching it on", "It is switched on"],
  install: [
    "Setting up Ace, your coding agents and your browser",
    "Ace, your coding agents and your browser are set up",
  ],
  claim: ["Connecting it to your account", "Connected to your account"],
} as const

/** Waits for the box and goes on to the chat with Ace by itself. */
export function Waiting({
  progress,
  slow,
  offline,
}: {
  progress: BoxProgress
  slow: boolean
  offline: boolean
}) {
  const { box, steps, etaSeconds } = progress
  const emails = useConfig()?.emailConfigured
  const ready = isOpen(box)
  const [wasReady] = useState(ready)
  const share = buildShare(progress, useNow())

  // The link into the box is single use and expires, so it is fetched at the last moment.
  const { mutate: open, error } = useMutation({
    mutationFn: () =>
      client.boxes.openUrl({ id: box.id, page: "setup", autonomy: introAutonomy(box.id) }),
    // Replaces this page: Back must not lead into the forward again.
    onSuccess: ({ url }) => window.location.replace(url),
  })
  useEffect(() => {
    if (!ready) return
    const timer = setTimeout(open, wasReady ? 0 : GREETING)
    return () => clearTimeout(timer)
  }, [ready, wasReady, open])

  // The introduction is gone, and the focus with it.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])

  return (
    <div className="relative flex flex-1 items-center justify-center overflow-x-clip p-6">
      <div
        aria-hidden
        className="pointer-events-none absolute size-[620px] max-w-full rounded-full bg-[radial-gradient(closest-side,rgba(124,122,255,.3),transparent)]"
      />
      <div className="relative flex w-full max-w-[440px] flex-col items-center gap-6">
        <AceSphere size={120} waiting />
        <div role="status" className="flex flex-col gap-2 text-center">
          <h1
            ref={heading}
            tabIndex={-1}
            className="font-bold text-[32px] leading-tight tracking-tight"
          >
            {ready ? t("Ace is here") : t("Ace is moving in")}
          </h1>
          <p className="text-white/70">
            {error
              ? t("Your Agentbox is ready, but it did not open.")
              : ready
                ? t("Your Agentbox is ready. Here we go.")
                : slow
                  ? emails
                    ? t(
                        "This takes longer than usual. We keep going and email you when it is ready.",
                      )
                    : t("This takes longer than usual. We keep going.")
                  : t("As soon as your Agentbox is ready, the conversation starts by itself.")}
          </p>
        </div>

        {error && (
          <Notice tone="danger" role="alert" className="w-full">
            <p>{errorMessage(error)}</p>
            <ShimmerButton className="mt-3" onClick={() => open()}>
              {t("Try again")}
            </ShimmerButton>
          </Notice>
        )}
        {offline && <ConnectionLost className="w-full" />}
        {(slow || error) && (
          <p className="flex gap-6 text-[13.5px] text-brand-ink underline underline-offset-4">
            <a href={SUPPORT_URL}>{t("Contact support")}</a>
            <Link href="/boxes">{t("Go to your boxes")}</Link>
          </p>
        )}

        <div className="flex w-full flex-col gap-2">
          <BuildBar share={share} live />
          <p className="flex justify-between text-sm text-white/70 tabular-nums">
            <span>{Math.floor(share * 100)} %</span>
            <span>
              {ready
                ? t("Done")
                : slow
                  ? t("Still working on it")
                  : etaSeconds === null
                    ? t("Almost done")
                    : timeLeft(etaSeconds)}
            </span>
          </p>
        </div>

        <ul className="flex w-full flex-col gap-3 rounded-2xl border border-white/10 bg-white/5 p-5 text-sm">
          {steps.map(({ id, status }) => {
            if (id === "ready") return null
            const [running, done] = TASKS[id]
            return (
              <li key={id} className={cn("flex gap-3", status === "pending" && "text-ink-faint")}>
                <StepIcon status={status} />
                {t(status === "done" ? done : running)}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
