"use client"

import { useQueryClient } from "@tanstack/react-query"
import type { JoinOffer } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { Spinner } from "@workspace/ui/components/spinner"
import { CopyField } from "@workspace/ui/composites/copy-field"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { type FormEvent, useEffect, useState } from "react"
import { AuthShell } from "@/components/auth-shell"
import { BrokenLink } from "@/components/broken-link"
import { CertExplainer } from "@/components/cert-explainer"
import { FormError } from "@/components/form-error"
import { FullPageSpinner } from "@/components/gate"
import { PasswordInput, PasswordMeter } from "@/components/password-field"
import { NewSignInName, validSignInName } from "@/components/sign-in-name"
import { ApiError, api } from "@/lib/api"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { useLinkCode, useOffer } from "@/lib/link"
import { passwordStrength } from "@/lib/password"

/** `/join/#invite=…`: an invitation opened in a browser in the network of the box. */
export function JoinForm() {
  const router = useRouter()
  const code = useLinkCode("invite")
  const offer = useOffer(code)
  const [server, setServer] = useState<string | null>(null)
  const isPassword = offer.data?.kind === "password"
  useEffect(() => {
    if (isPassword) router.replace(`/reset/#code=${code}`)
  }, [isPassword, code, router])

  if (server) return <Welcome server={server} />
  if (!code) return <BrokenLink />
  if (offer.error) return <BrokenLink error={offer.error} onRetry={() => void offer.refetch()} />
  if (!offer.data || isPassword) return <FullPageSpinner />
  return (
    <Join
      key={code}
      code={code}
      offer={offer.data}
      onJoined={setServer}
      onEnded={() => void offer.refetch()}
    />
  )
}

/** Once, since later nobody would look for it. */
function Welcome({ server }: { server: string }) {
  return (
    <AuthShell
      title={t("You are in")}
      description={t(
        "To use Agentbox on your phone or another computer, open the app there and sign in with this server:",
      )}
    >
      <CopyField value={server} copyLabel={t("Copy")} />
      <Button asChild size="lg" className="w-full">
        <Link href="/" replace>
          {t("Open Agentbox")}
        </Link>
      </Button>
    </AuthShell>
  )
}

function Join({
  code,
  offer,
  onJoined,
  onEnded,
}: {
  code: string
  offer: JoinOffer
  /** With the address to sign in at on other devices, when there is one. */
  onJoined: (server: string) => void
  onEnded: () => void
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [name, setName] = useState(offer.name)
  const [login, setLogin] = useState(offer.email ?? "")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const strongEnough = passwordStrength(password, [name, login]).score >= 3
  const canSubmit = name.trim() && validSignInName(login) && strongEnough

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setPending(true)
    setError(null)
    try {
      const joined = await api.join({ code, name: name.trim(), login: login.trim(), password })
      queryClient.clear()
      if (joined.server) return onJoined(joined.server)
      router.replace("/")
    } catch (err) {
      setPending(false)
      const status = err instanceof ApiError ? err.status : 0
      // Meanwhile used, withdrawn or expired: look again and say why.
      if (status === 404 || status === 410) return onEnded()
      setError(
        status === 409
          ? t("Somebody on this box already signs in with this. Choose another one.")
          : errorMessage(err),
      )
    }
  }

  return (
    <AuthShell
      title={
        offer.invitedBy
          ? t("{name} invites you to {team}", { name: offer.invitedBy, team: offer.team })
          : t("You are invited to {team}", { team: offer.team })
      }
      description={t("Choose how you sign in from now on.")}
      aside={
        <>
          <CertExplainer guest />
          <p className="text-center text-muted-foreground text-sm">
            {t("Already in the team?")}{" "}
            <Link href="/login/" className="text-foreground underline-offset-4 hover:underline">
              {t("Sign in")}
            </Link>
          </p>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate>
        <FieldGroup>
          <FormError message={error} />
          <Field>
            <FieldLabel htmlFor="name">{t("Your name")}</FieldLabel>
            <Input
              id="name"
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              maxLength={60}
              required
              aria-describedby="name-help"
            />
            <FieldDescription id="name-help" className="text-xs">
              {t("Others see it on what you do here.")}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="login">{t("Mail address or username")}</FieldLabel>
            <NewSignInName id="login" value={login} onChange={(e) => setLogin(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="password">{t("Password")}</FieldLabel>
            <PasswordInput
              id="password"
              name="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              placeholder={t("At least 12 characters")}
              required
              aria-describedby="password-meter"
            />
            <PasswordMeter id="password-meter" password={password} userInputs={[name, login]} />
          </Field>
          <Button type="submit" size="lg" className="w-full" disabled={!canSubmit || pending}>
            {pending ? <Spinner /> : null}
            {t("Join {team}", { team: offer.team })}
          </Button>
        </FieldGroup>
      </form>
    </AuthShell>
  )
}
