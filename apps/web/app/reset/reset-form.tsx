"use client"

import type { JoinOffer } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { CopyField } from "@workspace/ui/composites/copy-field"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { type FormEvent, type ReactNode, useEffect, useState } from "react"
import { AuthShell } from "@/components/auth-shell"
import { BrokenLink } from "@/components/broken-link"
import { FormError } from "@/components/form-error"
import { FullPageSpinner } from "@/components/gate"
import { PasswordInput, PasswordMeter } from "@/components/password-field"
import { ApiError, api, plainOtp } from "@/lib/api"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { useLinkCode, useOffer } from "@/lib/link"
import { passwordStrength } from "@/lib/password"

/** With a link from an admin for that person, without one for the owner. */
export function ResetForm() {
  const code = useLinkCode("code")
  return code ? <WithLink key={code} code={code} /> : <OwnerReset />
}

function WithLink({ code }: { code: string }) {
  const router = useRouter()
  const offer = useOffer(code)
  const isInvite = offer.data?.kind === "invite"
  useEffect(() => {
    if (isInvite) router.replace(`/join/#invite=${code}`)
  }, [isInvite, code, router])

  if (offer.error) return <BrokenLink error={offer.error} onRetry={() => void offer.refetch()} />
  if (!offer.data || isInvite) return <FullPageSpinner />
  return <PersonReset code={code} offer={offer.data} onEnded={() => void offer.refetch()} />
}

function PersonReset({
  code,
  offer,
  onEnded,
}: {
  code: string
  offer: JoinOffer
  onEnded: () => void
}) {
  return (
    <AuthShell
      title={t("Hello {name}", { name: offer.name })}
      description={t("Choose a new password. You are then signed out in every browser.")}
    >
      <NewPassword
        ready
        about={[offer.name, offer.email ?? ""]}
        save={(password) => api.joinPassword({ code, password })}
        onError={(status) => {
          // Meanwhile used or expired: look again and say why.
          if (status === 404 || status === 410) onEnded()
          return undefined
        }}
      />
    </AuthShell>
  )
}

function OwnerReset() {
  const [otp, setOtp] = useState("")
  return (
    <AuthShell
      title={t("Reset the owner password")}
      description={t(
        "You need access to the console of the box. That is the proof that you own it.",
      )}
      aside={
        <div className="space-y-2 text-balance text-center text-muted-foreground text-sm">
          <p>{t("Not the owner? Ask an admin of this box for a link to set a new password.")}</p>
          <p>
            {t("Remembered it?")}{" "}
            <Link href="/login/" className="text-foreground underline-offset-4 hover:underline">
              {t("Sign in")}
            </Link>
          </p>
        </div>
      }
    >
      <ol className="list-decimal space-y-2 pl-5 text-muted-foreground text-sm marker:text-foreground">
        <li>
          {t("On the box, run:")}
          <CopyField value="sudo agentbox reset-owner" copyLabel={t("Copy")} className="mt-1.5" />
        </li>
        <li>{t("Enter the reset code it prints and choose a new password.")}</li>
      </ol>
      <NewPassword
        ready={otp.trim() !== ""}
        save={(password) => api.reset({ otp: plainOtp(otp), password })}
        onError={(status) =>
          status === 401
            ? t("This code is wrong or expired. Run the command again for a new one.")
            : undefined
        }
      >
        <Field>
          <FieldLabel htmlFor="otp">{t("Reset code")}</FieldLabel>
          <Input
            id="otp"
            value={otp}
            onChange={(e) => setOtp(e.target.value)}
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            className="font-mono"
            required
          />
          <FieldDescription>{t("The code only allows setting a new password.")}</FieldDescription>
        </Field>
      </NewPassword>
    </AuthShell>
  )
}

/** The field for the password with its button; afterwards one signs in with it. */
function NewPassword({
  ready,
  about,
  save,
  onError,
  children,
}: {
  ready: boolean
  /** What the password must not contain. */
  about?: string[]
  save: (password: string) => Promise<unknown>
  /** May answer a better text for this status. */
  onError: (status: number) => string | undefined
  children?: ReactNode
}) {
  const router = useRouter()
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const canSubmit = ready && passwordStrength(password, about).score >= 3

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setPending(true)
    setError(null)
    try {
      await save(password)
      toast.success(t("Password changed. Sign in with the new one."))
      router.replace("/login/")
    } catch (err) {
      setError(onError(err instanceof ApiError ? err.status : 0) || errorMessage(err))
      setPending(false)
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <FieldGroup>
        <FormError message={error} />
        {children}
        <Field>
          <FieldLabel htmlFor="password">{t("New password")}</FieldLabel>
          <PasswordInput
            id="password"
            name="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            required
            aria-describedby="password-meter"
          />
          <PasswordMeter id="password-meter" password={password} userInputs={about} />
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={!canSubmit || pending}>
          {pending ? <Spinner /> : null}
          {t("Set new password")}
        </Button>
      </FieldGroup>
    </form>
  )
}
