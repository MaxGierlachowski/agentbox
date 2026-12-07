"use client"

import { useMutation, useQuery } from "@tanstack/react-query"
import { safeNext } from "@workspace/cloud-contract"
import { Alert, AlertDescription } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Field, FieldGroup, FieldLabel, FieldSeparator } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { Spinner } from "@workspace/ui/components/spinner"
import { AuthShell } from "@workspace/ui/composites/auth-shell"
import { CircleAlertIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { parseAsString, useQueryState } from "nuqs"
import { type FormEvent, useEffect, useState } from "react"
import { GitHubIcon } from "../../components/github-icon"
import { errorMessage, go, orpc } from "../../lib/orpc"

export function SignInForm() {
  const router = useRouter()
  const [failed] = useQueryState("error", parseAsString)
  // Where the user was going (the edge's login hop, a panel page); both flows carry it through.
  const [nextParam] = useQueryState("next", parseAsString)
  const next = safeNext(nextParam)
  const [email, setEmail] = useState("")
  const me = useQuery({ ...orpc.auth.me.queryOptions(), retry: false })
  const request = useMutation(
    orpc.auth.requestLink.mutationOptions({
      onSuccess: () => router.push(`/check-email/?email=${encodeURIComponent(email.trim())}`),
    }),
  )

  // Already signed in: on to `next` (it may be an api route, so a full page load) or the boxes.
  useEffect(() => {
    if (me.isSuccess) {
      if (next) go(next)
      else router.replace("/")
    }
  }, [me.isSuccess, next, router])

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    request.mutate({ email: email.trim(), ...(next ? { next } : {}) })
  }
  const github = `/api/auth/github/start${next ? `?next=${encodeURIComponent(next)}` : ""}`

  const error = request.error
    ? errorMessage(request.error)
    : failed
      ? "That sign-in did not work. The link may have expired; request a new one."
      : null

  return (
    <AuthShell
      title="Sign in to agentbox Hosted"
      description="New here? Signing in creates your account. The first 7 days are free."
    >
      <FieldGroup>
        {error ? (
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <Button variant="outline" size="lg" className="w-full" onClick={() => go(github)}>
          <GitHubIcon />
          Continue with GitHub
        </Button>
        <FieldSeparator>or</FieldSeparator>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </Field>
            <Button type="submit" size="lg" className="w-full" disabled={request.isPending}>
              {request.isPending ? <Spinner /> : null}
              Email me a sign-in link
            </Button>
          </FieldGroup>
        </form>
      </FieldGroup>
    </AuthShell>
  )
}
