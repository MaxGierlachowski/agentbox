"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { Me, Template } from "@workspace/cloud-contract"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { LayoutTemplate } from "lucide-react"
import Link from "next/link"
import { useEffect, useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { List, Row } from "@/components/list"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { TextButton } from "@/components/text-button"
import { client, orpc } from "@/lib/orpc"
import { canManage } from "@/lib/session"
import { READY_TEMPLATES, readDraft } from "@/lib/templates"
import { type Draft, TemplateEditor } from "./template-editor"

const BLANK: Draft = { name: "", description: "", roles: [], instructions: "", firstTask: "" }

export function TemplatesView() {
  return (
    <PanelShell
      crumb="Templates"
      title="Templates"
      description="Start a new box that already knows its job. Your team shares its templates."
    >
      {/* Another team starts with its own list. */}
      {(me) => <Templates key={me.team.id} me={me} />}
    </PanelShell>
  )
}

function Templates({ me }: { me: Me }) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const manage = canManage(me)
  // Opened from a box ("Save as a template"): start with what that box does.
  useEffect(() => {
    const shared = readDraft(location.hash)
    if (!shared) return
    history.replaceState(null, "", location.pathname)
    if (manage) setDraft(shared)
  }, [manage])
  if (draft) return <TemplateEditor draft={draft} onClose={() => setDraft(null)} />
  return (
    <div className="flex flex-col gap-[18px]">
      <Own me={me} manage={manage} onEdit={setDraft} />
      <Section title="Ready made" description="Use one as it is, or make it fit your company.">
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {READY_TEMPLATES.map((t) => (
            <li
              key={t.id}
              className="flex flex-col gap-1.5 rounded-2xl border border-hairline bg-surface-sunken p-5"
            >
              <h3 className="font-semibold text-[15px]">{t.name}</h3>
              <p className="flex-1 text-[13.5px] text-ink-muted">{t.description}</p>
              {manage && (
                <div className="mt-3 flex items-center gap-5">
                  <UseLink template={t} />
                  <TextButton
                    aria-label={`Customize ${t.name}`}
                    onClick={() => setDraft({ ...t, id: undefined })}
                  >
                    Customize
                  </TextButton>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  )
}

const UseLink = ({ template }: { template: { id: string; name: string } }) => (
  <Link
    href={`/new?template=${template.id}`}
    aria-label={`Use for a new box: ${template.name}`}
    className="rounded text-[13.5px] text-brand-ink underline-offset-4 hover:underline"
  >
    Use for a new box
  </Link>
)

function Own({ me, manage, onEdit }: { me: Me; manage: boolean; onEdit: (draft: Draft) => void }) {
  const queryClient = useQueryClient()
  const own = useQuery(orpc.templates.list.queryOptions())
  const [deleting, setDeleting] = useState<Template | null>(null)
  const empty = own.data?.length === 0
  return (
    <Section
      title="Your templates"
      description={
        empty
          ? "None yet. Write one, or customize a ready made one below."
          : `Everybody in ${me.team.name} sees them. Boxes that already run do not change.`
      }
      action={
        manage && (
          <ShimmerButton tone="ghost" onClick={() => onEdit(BLANK)}>
            New template
          </ShimmerButton>
        )
      }
    >
      {empty ? null : (
        <>
          <List loading={own.isPending} error={own.error}>
            {own.data?.map((t) => (
              <Row
                key={t.id}
                icon={<LayoutTemplate aria-hidden className="size-4" />}
                title={<span className="wrap-anywhere">{t.name}</span>}
                meta={t.description}
                action={
                  manage && (
                    <span className="flex flex-wrap items-center gap-x-5">
                      <UseLink template={t} />
                      <TextButton aria-label={`Edit ${t.name}`} onClick={() => onEdit(t)}>
                        Edit
                      </TextButton>
                      <TextButton
                        danger
                        aria-label={`Delete ${t.name}`}
                        onClick={() => setDeleting(t)}
                      >
                        Delete
                      </TextButton>
                    </span>
                  )
                }
              />
            ))}
          </List>
          {deleting && (
            <ConfirmDialog
              open
              onOpenChange={(open) => !open && setDeleting(null)}
              title={`Delete ${deleting.name}?`}
              description="Nobody in your team can use it for a new box anymore. Boxes made from it stay as they are."
              confirmLabel="Delete template"
              onConfirm={async () => {
                await client.templates.delete({ id: deleting.id })
                await queryClient.invalidateQueries({ queryKey: orpc.templates.key() })
              }}
            />
          )}
        </>
      )}
    </Section>
  )
}
