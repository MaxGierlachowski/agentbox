"use client"

import { useMutation } from "@tanstack/react-query"
import { Alert, AlertDescription } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"
import { AuthShell } from "@workspace/ui/composites/auth-shell"
import { CircleAlertIcon } from "lucide-react"
import Link from "next/link"
import { parseAsString, useQueryState } from "nuqs"
import { Suspense } from "react"
import { FullPageSpinner } from "../../../components/full-page-spinner"
import { authErrorMessage, signInPath } from "../../../lib/auth"
import { go, orpc } from "../../../lib/orpc"

/**
 * The mailed sign-in link lands here. The token is used only when the person clicks, so mail
 * scanners that open every link cannot use it up.
 */
function Confirm() {
  const [token] = useQueryState("token", parseAsString)
  const [next] = useQueryState("next", parseAsString)
  const consume = useMutation(
    orpc.auth.consumeLink.mutationOptions({ onSuccess: (r) => go(r.next) }),
  )

  return (
    <AuthShell title="Sign in to agentbox Hosted" description="Continue to sign in on this device.">
      {consume.isError || !token ? (
        <div className="space-y-4">
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertDescription>{authErrorMessage("link_invalid")}</AlertDescription>
          </Alert>
          <Button asChild variant="outline" className="w-full">
            <Link href={signInPath(next)}>Request a new link</Link>
          </Button>
        </div>
      ) : (
        <Button
          size="lg"
          className="w-full"
          disabled={consume.isPending || consume.isSuccess}
          onClick={() => consume.mutate({ token, ...(next ? { next } : {}) })}
        >
          {consume.isPending || consume.isSuccess ? <Spinner /> : null}
          Continue
        </Button>
      )}
    </AuthShell>
  )
}

export default function ConfirmPage() {
  return (
    <Suspense fallback={<FullPageSpinner />}>
      <Confirm />
    </Suspense>
  )
}
