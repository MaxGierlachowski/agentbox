"use client"

import Link from "next/link"
import { ContinueWithAccount } from "@/components/continue-with-account"
import { t } from "@/lib/i18n"

export function LoginForm() {
  return (
    <div className="flex flex-col gap-[18px]">
      <div>
        <h1 className="font-[680] text-4xl tracking-display">{t("Welcome back")}</h1>
        <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
          {t(
            "Sign in with your Agentbox account: a passkey, your password or a code by email, whatever you set up.",
          )}
        </p>
      </div>
      <ContinueWithAccount mode="signIn" label={t("Continue to sign in")} />
      <p className="text-[13.5px] text-ink-muted">
        {t("New to Agentbox?")}{" "}
        <Link href="/signup" className="text-brand-ink underline underline-offset-4">
          {t("Create an account")}
        </Link>
      </p>
    </div>
  )
}
