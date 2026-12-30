"use client"

import { useMutation, useQuery } from "@tanstack/react-query"
import type { ConnectRequest, Me } from "@workspace/cloud-contract"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { useQueryState } from "nuqs"
import { type FormEvent, type ReactNode, useEffect, useState } from "react"
import { Field, Notice } from "@/components/field"
import { PageError, PageLoading } from "@/components/loading"
import { TextButton } from "@/components/text-button"
import { signInHref } from "@/lib/auth"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"
import { useLogout } from "@/lib/use-logout"

/** An app sent somebody here to sign in in the browser; the code proves that it is theirs. */
export function ConnectDevice() {
  const [id] = useQueryState("id", { defaultValue: "" })
  const [done, setDone] = useState(false)
  const me = useQuery(orpc.me.queryOptions())
  const request = useQuery(
    orpc.connect.get.queryOptions({ input: { id }, enabled: me.isSuccess, retry: false }),
  )
  const signedOut = me.isError && isUnauthorized(me.error)
  useEffect(() => {
    const { pathname, search } = window.location
    if (signedOut) window.location.replace(signInHref("signIn", `${pathname}${search}`))
  }, [signedOut])

  if (done)
    return (
      <Message title={t("You are signed in")}>
        {t("Go back to the app. You can close this page.")}
      </Message>
    )
  if (me.isError && !signedOut)
    return <PageError message={errorMessage(me.error)} onRetry={() => me.refetch()} />
  if (request.isError)
    return <Message title={t("Start again in the app")}>{errorMessage(request.error)}</Message>
  if (!me.data || !request.data) return <PageLoading />
  return <Confirm id={id} me={me.data} request={request.data} onDone={() => setDone(true)} />
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="status">
      <h1 className="font-[680] text-4xl tracking-display">{title}</h1>
      <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">{children}</p>
    </div>
  )
}

function Confirm({
  id,
  me,
  request: { device },
  onDone,
}: {
  id: string
  me: Me
  request: ConnectRequest
  onDone: () => void
}) {
  const [code, setCode] = useState("")
  const logout = useLogout()
  const confirm = useMutation({
    mutationFn: () => client.connect.confirm({ id, code }),
    onSuccess: onDone,
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (code.length === 4) confirm.mutate()
  }
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-[18px]">
      <div>
        <h1 className="font-[680] text-4xl tracking-display">{t("Sign in to the app")}</h1>
        <p className="wrap-anywhere mt-2.5 text-[15.5px] text-ink-muted leading-normal">
          {t("New device: {name}", { name: device.name })}
          <br />
          {t("Signed in as {email}.", { email: me.user.email })}
        </p>
      </div>
      <Field
        label={t("Code from the app")}
        hint={t("4 digits")}
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        maxLength={4}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        error={confirm.error ? errorMessage(confirm.error) : null}
      />
      <Notice tone="caution">
        {t("Confirm only if you are signing in to the app yourself right now.")}
      </Notice>
      <ShimmerButton
        type="submit"
        size="lg"
        className="w-full"
        loading={confirm.isPending}
        disabled={code.length !== 4}
      >
        {t("Confirm")}
      </ShimmerButton>
      <TextButton onClick={() => logout.mutate()} disabled={logout.isPending}>
        {t("This is not my account. Sign out")}
      </TextButton>
    </form>
  )
}
