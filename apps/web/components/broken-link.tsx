import type { JoinRefusal } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import Link from "next/link"
import { ApiError } from "@/lib/api"
import { errorMessage } from "@/lib/errors"
import { type Text, t } from "@/lib/i18n"
import { AuthShell } from "./auth-shell"

const REASONS: Partial<Record<JoinRefusal["reason"], Text>> = {
  unknown: "This box does not know the link. Check that you copied all of it.",
  expired: "It has expired. Ask for a new one.",
  used: "It was already used. If that was you, sign in. Otherwise ask for a new one.",
  revoked: "The invitation was withdrawn. Ask whoever invited you.",
  renewed: "There is a newer link. Ask for it.",
}

/** Instead of the form: why an invitation or a link for a new password does not work. */
export function BrokenLink({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
  const reason = error instanceof ApiError && error.reason ? REASONS[error.reason] : undefined
  if (error && !reason) {
    return (
      <AuthShell title={t("Something went wrong")} description={errorMessage(error)}>
        <Button size="lg" className="w-full" onClick={onRetry}>
          {t("Try again")}
        </Button>
      </AuthShell>
    )
  }
  return (
    <AuthShell
      title={t("This link does not work")}
      description={t(reason ?? "This link is not complete. Copy all of it and open it again.")}
    >
      <Button asChild size="lg" variant="outline" className="w-full">
        <Link href="/login/">{t("Sign in")}</Link>
      </Button>
    </AuthShell>
  )
}
