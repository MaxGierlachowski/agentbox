"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { Me, Template } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { LayoutTemplate } from "lucide-react"
import Link from "next/link"
import { useEffect, useLayoutEffect, useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { Notice } from "@/components/field"
import { List, Row } from "@/components/list"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { TextButton } from "@/components/text-button"
import { t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"
import { canManage } from "@/lib/session"
import {
  dropDraft,
  keepDraft,
  keptDraft,
  messageForAce,
  readyTemplates,
  shareLink,
  type TemplateText,
} from "@/lib/templates"
import { type Draft, TemplateEditor } from "./template-editor"

const BLANK: Draft = {
  name: "",
  description: "",
  roles: [],
  instructions: "",
  assistants: [],
  routines: [],
  firstTask: "",
}

export function TemplatesView() {
  // Before the first request: signed out people go to the sign in and come back without the hash.
  useLayoutEffect(keepDraft, [])
  return (
    <PanelShell
      crumb={t("Templates")}
      title={t("Templates")}
      description={t("Start a new box that already knows its job. Your team shares its templates.")}
    >
      {/* Another team starts with its own list. */}
      {(me) => <Templates key={me.team.id} me={me} />}
    </PanelShell>
  )
}

function Templates({ me }: { me: Me }) {
  const manage = canManage(me)
  // "Save this box as a template" on a box, or a link somebody shared.
  const [received] = useState(keptDraft)
  const [draft, setDraft] = useState<Draft | null>(manage ? received : null)
  useEffect(dropDraft, [])
  if (draft) {
    const shared = draft === received && draft.name !== ""
    return <TemplateEditor draft={draft} shared={shared} onClose={() => setDraft(null)} />
  }
  return (
    <div className="flex flex-col gap-[18px]">
      {received && !manage && (
        <Notice>
          {t("Only admins of {team} can save this template. Ask one of them.", {
            team: me.team.name,
          })}
        </Notice>
      )}
      <Own me={me} manage={manage} onEdit={setDraft} />
      <Section
        title={t("Ready made")}
        description={t("Use one as it is, or make it fit your company.")}
      >
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {readyTemplates().map((template) => (
            <li
              key={template.id}
              className="flex flex-col gap-1.5 rounded-2xl border border-hairline bg-surface-sunken p-5"
            >
              <h3 className="font-semibold text-[15px]">{template.name}</h3>
              <p className="flex-1 text-[13.5px] text-ink-muted">{template.description}</p>
              <div className="mt-3 flex flex-wrap items-center gap-x-5">
                {manage && (
                  <>
                    <UseLink template={template} />
                    <TextButton
                      aria-label={t("Customize {name}", { name: template.name })}
                      onClick={() => setDraft({ ...template, id: undefined })}
                    >
                      {t("Customize")}
                    </TextButton>
                  </>
                )}
                <CopyForAce template={template} />
              </div>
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
    aria-label={t("Use for a new box: {name}", { name: template.name })}
    className="rounded text-[13.5px] text-brand-ink underline-offset-4 hover:underline"
  >
    {t("Use for a new box")}
  </Link>
)

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(done)
  } catch {
    toast.error(t("Copying did not work. Allow it in your browser and try again."))
  }
}

/** A running box takes a template over in the chat: Ace knows its box and asks when something is unclear. */
const CopyForAce = ({ template }: { template: TemplateText }) => (
  <TextButton
    aria-label={t("Copy for a running box: {name}", { name: template.name })}
    onClick={() =>
      copy(messageForAce(template), t("Copied. Paste it into the chat with Ace on your box."))
    }
  >
    {t("Copy for a running box")}
  </TextButton>
)

const ShareLink = ({ template }: { template: TemplateText }) => (
  <TextButton
    aria-label={t("Copy a link to {name}", { name: template.name })}
    onClick={() =>
      copy(shareLink(template), t("Link copied. Whoever opens it can read and save the template."))
    }
  >
    {t("Copy link")}
  </TextButton>
)

function Own({ me, manage, onEdit }: { me: Me; manage: boolean; onEdit: (draft: Draft) => void }) {
  const queryClient = useQueryClient()
  const own = useQuery(orpc.templates.list.queryOptions())
  const [deleting, setDeleting] = useState<Template | null>(null)
  const empty = own.data?.length === 0
  return (
    <Section
      title={t("Your templates")}
      description={
        empty
          ? t("None yet. Write one, or customize a ready made one below.")
          : t("Everybody in {team} sees them. Boxes that already run do not change.", {
              team: me.team.name,
            })
      }
      action={
        manage && (
          <ShimmerButton tone="ghost" onClick={() => onEdit(BLANK)}>
            {t("New template")}
          </ShimmerButton>
        )
      }
    >
      {empty ? null : (
        <>
          <List loading={own.isPending} error={own.error}>
            {own.data?.map((template) => (
              <Row
                key={template.id}
                icon={<LayoutTemplate aria-hidden className="size-4" />}
                title={<span className="wrap-anywhere">{template.name}</span>}
                meta={template.description}
                action={
                  <span className="flex flex-wrap items-center gap-x-5">
                    {manage && <UseLink template={template} />}
                    <CopyForAce template={template} />
                    <ShareLink template={template} />
                    {manage && (
                      <>
                        <TextButton
                          aria-label={t("Edit {name}", { name: template.name })}
                          onClick={() => onEdit(template)}
                        >
                          {t("Edit")}
                        </TextButton>
                        <TextButton
                          danger
                          aria-label={t("Delete {name}", { name: template.name })}
                          onClick={() => setDeleting(template)}
                        >
                          {t("Delete")}
                        </TextButton>
                      </>
                    )}
                  </span>
                }
              />
            ))}
          </List>
          {deleting && (
            <ConfirmDialog
              open
              onOpenChange={(open) => !open && setDeleting(null)}
              title={t("Delete {name}?", { name: deleting.name })}
              description={t(
                "Nobody in your team can use it for a new box anymore. Boxes made from it stay as they are.",
              )}
              confirmLabel={t("Delete template")}
              danger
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
