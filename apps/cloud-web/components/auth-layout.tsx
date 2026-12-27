"use client"

import { BeamCard } from "@workspace/ui/composites/stage/beam-card"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import { CreditCard, Lock, Server } from "lucide-react"
import type { ReactNode } from "react"
import { t } from "@/lib/i18n"
import { TopBar } from "./brand-link"

const STEPS = [
  {
    title: "Create your account",
    body: "Your Agentbox account with a passkey or password. That is the only account you make with us.",
  },
  {
    title: "Configure your box",
    body: "Pick a name and a location, then start your 7 day trial. Card on Stripe, nothing charged today.",
  },
  {
    title: "We build it, Ace sets it up with you",
    body: "A private server in Germany or Finland with your assistant Ace, coding agents and Chrome. Usually about 2 minutes.",
  },
] as const

/** Frame Cloud 2: form on the left, "What happens next" on a dotted stage on the right. */
export function AuthLayout({ children, active = 0 }: { children: ReactNode; active?: number }) {
  return (
    <div className="relative grid min-h-dvh lg:grid-cols-[minmax(0,680fr)_minmax(0,760fr)]">
      <div className="flex flex-col">
        <TopBar crumb={t("Cloud")} className="h-[72px] pl-5 sm:pl-12" />
        <main className="flex flex-1 items-center px-5 pt-6 pb-16 sm:px-12 lg:pl-[150px]">
          <div className="w-full max-w-[380px]">{children}</div>
        </main>
      </div>
      <aside
        aria-label={t("What happens next")}
        className="relative hidden overflow-hidden border-hairline border-l lg:flex lg:items-center lg:justify-center"
      >
        <div
          aria-hidden
          className="stage-dots absolute inset-0 [mask-image:radial-gradient(ellipse_at_50%_50%,#000_20%,transparent_70%)]"
        />
        <div
          aria-hidden
          className="absolute top-[120px] left-[120px] size-[620px] rounded-full bg-[radial-gradient(closest-side,rgba(124,122,255,.28),transparent)]"
        />
        <div className="relative w-[540px] max-w-[calc(100%-4rem)]">
          <BeamCard beam>
            <div className="flex flex-col gap-[22px] p-2">
              <div className="flex items-center justify-between">
                <h2 className="text-ink-faint text-xs uppercase tracking-[.08em]">
                  {t("What happens next")}
                </h2>
                <SignalPill tone="brand">{t("3 steps")}</SignalPill>
              </div>
              <ol className="flex flex-col gap-[22px]">
                {STEPS.map((s, i) => (
                  <li key={s.title} className="relative flex gap-4">
                    <span
                      className={cn(
                        "inline-flex size-8 shrink-0 items-center justify-center rounded-full border font-mono font-semibold text-[13px]",
                        i === active
                          ? "border-transparent bg-brand-solid text-on-brand shadow-[0_0_0_5px_rgba(124,122,255,.16)]"
                          : "border-hairline-strong bg-surface-sunken text-ink-muted",
                      )}
                    >
                      {i + 1}
                    </span>
                    {i < STEPS.length - 1 && (
                      <span
                        aria-hidden
                        className="absolute top-9 -bottom-[22px] left-[15.5px] w-px bg-[linear-gradient(var(--hairline-strong),transparent)]"
                      />
                    )}
                    <div>
                      <h3 className="font-semibold text-[15px]">{t(s.title)}</h3>
                      <p className="mt-0.5 text-[13.5px] text-ink-muted leading-normal">
                        {t(s.body)}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </BeamCard>
          <ul className="mt-[22px] flex flex-wrap justify-center gap-[18px] text-[12.5px] text-ink-faint">
            <li className="flex items-center gap-1.5">
              <Lock aria-hidden className="size-3.5" />
              {t("Secrets never leave your box")}
            </li>
            <li className="flex items-center gap-1.5">
              <Server aria-hidden className="size-3.5" />
              {t("EU hosting on Hetzner")}
            </li>
            <li className="flex items-center gap-1.5">
              <CreditCard aria-hidden className="size-3.5" />
              {t("Billing by Stripe")}
            </li>
          </ul>
        </div>
      </aside>
    </div>
  )
}
