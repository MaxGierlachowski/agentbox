"use client"

import { Button } from "@workspace/ui/components/button"
import { AuthShell } from "@workspace/ui/composites/auth-shell"
import { MailIcon } from "lucide-react"
import Link from "next/link"
import { parseAsString, useQueryState } from "nuqs"
import { Suspense } from "react"
import { FullPageSpinner } from "../../components/full-page-spinner"

function CheckEmail() {
  const [email] = useQueryState("email", parseAsString)
  return (
    <AuthShell
      title="Check your email"
      description={
        <>
          We sent a sign-in link to <b className="text-foreground">{email ?? "your address"}</b>. It
          works once and expires in 15 minutes.
        </>
      }
    >
      <div className="flex items-start gap-3 rounded-lg bg-muted p-4 text-muted-foreground text-sm">
        <MailIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>Open the link on this device. Nothing there? Check your spam folder.</p>
      </div>
      <Button asChild variant="outline" className="w-full">
        <Link href="/sign-in/">Use a different address</Link>
      </Button>
    </AuthShell>
  )
}

export default function CheckEmailPage() {
  return (
    <Suspense fallback={<FullPageSpinner />}>
      <CheckEmail />
    </Suspense>
  )
}
