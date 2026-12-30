"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import { Checkbox } from "@workspace/ui/components/checkbox"
import { Field, FieldGroup, FieldLabel } from "@workspace/ui/components/field"
import { Spinner } from "@workspace/ui/components/spinner"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { parseAsString, useQueryState } from "nuqs"
import { type FormEvent, useEffect, useState } from "react"
import { AuthShell } from "@/components/auth-shell"
import { FormError } from "@/components/form-error"
import { FullPageSpinner } from "@/components/gate"
import { PasswordInput } from "@/components/password-field"
import { SignInNameInput } from "@/components/sign-in-name"
import { ApiError, api, go, isExternalPath, safeNext, setupStatusQuery } from "@/lib/api"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"

export function LoginForm() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [nextParam] = useQueryState("next", parseAsString)
  const next = safeNext(nextParam)
  const status = useQuery(setupStatusQuery)
  const [login, setLogin] = useState("")
  const [password, setPassword] = useState("")
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const canSubmit = login.trim() !== "" && password !== ""

  const unclaimed = status.data?.claimed === false
  useEffect(() => {
    if (unclaimed) router.replace("/setup/")
  }, [unclaimed, router])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setPending(true)
    setError(null)
    try {
      await api.login({ login: login.trim(), password, remember })
      await queryClient.invalidateQueries()
      const target = next ?? "/"
      if (isExternalPath(target)) go(target)
      else router.replace(target)
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? t("Mail address, username or password is wrong.")
          : errorMessage(err),
      )
      setPending(false)
    }
  }

  if (status.isPending || unclaimed) return <FullPageSpinner />

  return (
    <AuthShell title={t("Sign in")} description={t("Sign in to your Agentbox.")}>
      <form onSubmit={onSubmit}>
        <FieldGroup>
          <FormError message={error} />
          <Field>
            <FieldLabel htmlFor="login">{t("Mail address or username")}</FieldLabel>
            <SignInNameInput
              id="login"
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              autoFocus
            />
          </Field>
          <Field>
            <div className="flex items-baseline justify-between">
              <FieldLabel htmlFor="password">{t("Password")}</FieldLabel>
              <Link
                href="/reset/"
                className="text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
              >
                {t("Forgot your password?")}
              </Link>
            </div>
            <PasswordInput
              id="password"
              name="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </Field>
          <Field orientation="horizontal">
            <Checkbox
              id="remember"
              checked={remember}
              onCheckedChange={(v) => setRemember(v === true)}
            />
            <FieldLabel htmlFor="remember" className="font-normal">
              {t("Keep me signed in for 30 days")}
            </FieldLabel>
          </Field>
          <Button type="submit" size="lg" className="w-full" disabled={!canSubmit || pending}>
            {pending ? <Spinner /> : null}
            {t("Sign in")}
          </Button>
        </FieldGroup>
      </form>
    </AuthShell>
  )
}
