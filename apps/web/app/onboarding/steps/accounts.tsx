"use client"

import { useQueries, useQuery } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { useState } from "react"
import { BrowserFrame } from "@/components/browser-frame"
import { asDetail, EnvCard, OAuthCard } from "@/components/connect-cards"
import { SiteChecklist, useDoneSites } from "@/components/site-checklist"
import { selectionIds, useToolkit } from "@/lib/catalog"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

const GOOGLE = "https://accounts.google.com/"
/** Code has its own screen. */
const isCode = (s: string) => /github|gitlab|bitbucket/.test(s)

/** The owner's services: a sign-in in the box's browser, or a connector for the ones that have one. */
export function AccountsStep() {
  const w = useWizard()
  const { roles, selection, suggestedSites } = w.state
  const toolkit = useToolkit()
  const suggested = useQuery(
    orpc.catalog.suggest.queryOptions({ input: { roles, refine: false }, staleTime: 60_000 }),
  )
  const [browsing, setBrowsing] = useState(false)
  const [more, setMore] = useState(!w.embedded)
  const [doneSites] = useDoneSites()

  const sites = [...new Set([GOOGLE, ...suggestedSites])].filter((s) => !isCode(s))
  const installed = toolkit.data ? selectionIds(toolkit.data.installed) : []
  const offered = (suggested.data?.items ?? []).filter((h) => h.needsAuth).map((h) => h.id)
  const ids = [...new Set([...selectionIds(selection), ...offered])].filter(
    (id) => !id.startsWith("skill.") && !isCode(id),
  )
  const details = useQueries({
    queries: ids.map((id) => ({
      ...orpc.catalog.get.queryOptions({ input: { id } }),
      staleTime: Number.POSITIVE_INFINITY,
    })),
  })
  const services = details.flatMap(({ data: hit }) => {
    if (!hit) return []
    const { auth, env = [] } = asDetail(hit.detail)
    // A connector that needs the owner's own app asks for its values first, then for the sign-in.
    const needsValues = env.length > 0 && !(auth?.type === "oauth" && installed.includes(hit.id))
    return auth?.type === "oauth" || env.length ? [{ hit, env, needsValues }] : []
  })
  const easy = services.filter((s) => !s.needsValues)
  const keys = services.filter((s) => s.needsValues)

  return (
    <StepLayout
      title="Apps and services"
      description="Connect what you use every day. All of it is optional, and every sign-in stays on this box."
      onContinue={async () => {
        if (sites.some((s) => doneSites.includes(s))) await w.save({ completed: ["browser"] })
        await w.advance()
      }}
    >
      <section aria-labelledby="sites-title" className="space-y-3">
        <div>
          <h2 id="sites-title" className="font-medium text-sm">
            Sign in once, Ace can use it
          </h2>
          <p className="text-muted-foreground text-sm">
            Opens in the browser of your box. Tick what you have signed in to.
          </p>
        </div>
        <SiteChecklist sites={sites} onOpen={() => setBrowsing(true)} />
        {browsing ? <BrowserFrame className="h-[28rem]" /> : null}
      </section>

      {suggested.isPending ? <Skeleton className="h-32" /> : null}
      {easy.length ? (
        <section aria-labelledby="oauth-title" className="space-y-3">
          <h2 id="oauth-title" className="font-medium text-sm">
            Connect directly
          </h2>
          {easy.map(({ hit }) => (
            <OAuthCard key={hit.id} hit={hit} />
          ))}
        </section>
      ) : null}

      {keys.length && !more ? (
        <Button variant="link" className="h-8 p-0" onClick={() => setMore(true)}>
          More services that need a key
        </Button>
      ) : null}
      {keys.length && more ? (
        <section aria-labelledby="env-title" className="space-y-3">
          <h2 id="env-title" className="font-medium text-sm">
            Services that need a key
          </h2>
          <div className="grid gap-4 xl:grid-cols-2">
            {keys.map(({ hit, env }) => (
              <EnvCard key={hit.id} hit={hit} env={env} done={installed.includes(hit.id)} />
            ))}
          </div>
        </section>
      ) : null}
    </StepLayout>
  )
}
