"use client"

import { useQueries } from "@tanstack/react-query"
import { Skeleton } from "@workspace/ui/components/skeleton"
import {
  asDetail,
  CliLoginCard,
  EnvCard,
  GitIdentityCard,
  OAuthCard,
  useGitIdentity,
} from "@/components/connect-cards"
import { selectionIds, useToolkit } from "@/lib/catalog"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

export function AccountsStep() {
  const w = useWizard()
  const sel = w.state.selection
  const toolkit = useToolkit()
  const identity = useGitIdentity()
  const installed = new Set(toolkit.data ? selectionIds(toolkit.data.installed) : [])
  const ids = selectionIds(sel).filter((id) => !id.startsWith("skill."))
  const details = useQueries({
    queries: ids.map((id) => ({
      ...orpc.catalog.get.queryOptions({ input: { id } }),
      staleTime: Number.POSITIVE_INFINITY,
    })),
  })
  const loading = details.some((d) => d.isPending)
  const items = details.flatMap((d) =>
    d.data ? [{ hit: d.data, detail: asDetail(d.data.detail) }] : [],
  )
  // A connector that needs the owner's own OAuth client asks for it first, then for the sign-in.
  const needsValues = (i: (typeof items)[number]) =>
    (i.detail.env ?? []).length > 0 && !installed.has(i.hit.id)
  const isOAuth = (i: (typeof items)[number]) => i.detail.auth?.type === "oauth"
  const oauth = items.filter((i) => isOAuth(i) && !needsValues(i))
  const withEnv = items.filter((i) =>
    isOAuth(i) ? needsValues(i) : (i.detail.env ?? []).length > 0,
  )

  return (
    <StepLayout
      title="Connect accounts"
      description="Sign in to the services your agents should use. All of this is optional, and every sign-in stays on this box."
      onContinue={async () => {
        if (identity.canSave) await identity.save()
        await w.advance()
      }}
      pending={identity.saving}
    >
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <CliLoginCard cli="gh" />
        {sel.clis.includes("cli.glab") ? <CliLoginCard cli="glab" /> : null}
      </div>

      {loading ? <Skeleton className="h-32" /> : null}

      {oauth.length ? (
        <section aria-labelledby="oauth-title" className="space-y-3">
          <h2 id="oauth-title" className="font-medium text-sm">
            Services that sign in with your account
          </h2>
          <div className="grid gap-4">
            {oauth.map(({ hit }) => (
              <OAuthCard key={hit.id} hit={hit} />
            ))}
          </div>
        </section>
      ) : null}

      {withEnv.length ? (
        <section aria-labelledby="env-title" className="space-y-3">
          <h2 id="env-title" className="font-medium text-sm">
            API keys and settings
          </h2>
          <div className="grid gap-4 xl:grid-cols-2">
            {withEnv.map(({ hit, detail }) => (
              <EnvCard key={hit.id} hit={hit} env={detail.env ?? []} done={installed.has(hit.id)} />
            ))}
          </div>
        </section>
      ) : null}

      <GitIdentityCard identity={identity} />
    </StepLayout>
  )
}
