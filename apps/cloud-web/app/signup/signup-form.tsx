"use client"

import Link from "next/link"
import { ContinueWithAccount } from "@/components/continue-with-account"
import { SignupTerms } from "@/components/legal"
import { t } from "@/lib/i18n"

export function SignupForm() {
  return (
    <div className="flex flex-col gap-[18px]">
      <div>
        <h1 className="font-[680] text-4xl tracking-display">{t("Create your account")}</h1>
        <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
          {t("Sign up with your email, then name your box.")}
        </p>
      </div>
      <ContinueWithAccount mode="signUp" label={t("Create account")} />
      <SignupTerms />
      <p className="text-[13.5px] text-ink-muted">
        {t("Already have an account?")}{" "}
        <Link href="/login" className="text-brand-ink underline underline-offset-4">
          {t("Sign in")}
        </Link>
      </p>
    </div>
  )
}
