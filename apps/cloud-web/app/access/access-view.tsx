"use client"

import type { Box, Me } from "@workspace/cloud-contract"
import { AgentboxMark } from "@workspace/ui/composites/stage/stage-top-bar"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { AccessDialog } from "@/app/boxes/access-dialog"
import { Activity, Invite, Name, People } from "@/app/team/team-view"
import { InTheBox } from "@/components/in-the-box"
import { List, Row } from "@/components/list"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { TextButton } from "@/components/text-button"
import { isDeleting, useBoxes } from "@/lib/boxes"
import { plural } from "@/lib/format"
import { canManage } from "@/lib/session"
import { useConfig } from "@/lib/use-config"

/** The team and who of it uses which box. */
export function AccessView() {
  const router = useRouter()
  const config = useConfig()
  const old = config && !config.journey
  useEffect(() => {
    if (old) router.replace("/team")
  }, [old, router])
  return (
    <PanelShell
      crumb="Access"
      title="Access"
      description="Who works with you, and on which box. People are free, you pay per box."
    >
      {(me) => (
        // Another team starts with fresh forms.
        <div key={me.team.id} className="flex flex-col gap-[18px]">
          <People
            me={me}
            description="Members use boxes. Admins also manage boxes, access and billing."
          />
          {canManage(me) && <Invite />}
          <BoxAccess me={me} />
          <InTheBox
            text="Access here decides which people get into a box. Which phones and computers are paired, and what Ace may do on his own, you set in the box."
            links={[
              ["Phone and devices", "devices"],
              ["What Ace may do", "bot"],
            ]}
          />
          {canManage(me) && <Name me={me} />}
          {canManage(me) && <Activity />}
        </div>
      )}
    </PanelShell>
  )
}

const whoUses = ({ access }: Box) => {
  if (!access) return "Everybody in the team"
  return access.length === 0
    ? "Only admins"
    : `Admins and ${plural(access.length, "chosen member")}`
}

function BoxAccess({ me }: { me: Me }) {
  const boxes = useBoxes()
  const [changing, setChanging] = useState<Box | null>(null)
  const manage = canManage(me)
  const shown = boxes.data?.filter((b) => !isDeleting(b)) ?? []
  return (
    <Section
      title="Access to boxes"
      description={
        manage
          ? "Everybody in the team can use a box until you limit it."
          : "The boxes you can use. An admin of the team can change that."
      }
    >
      {boxes.isSuccess && shown.length === 0 ? (
        <p className="text-ink-muted text-sm">
          No box yet.{" "}
          {manage && (
            <Link href="/new" className="text-brand-ink underline underline-offset-4">
              Configure your box
            </Link>
          )}
        </p>
      ) : (
        <List loading={boxes.isPending} error={boxes.isLoadingError ? boxes.error : null}>
          {shown.map((b) => (
            <Row
              key={b.id}
              icon={<AgentboxMark className="size-9 rounded-xl" />}
              title={<span className="wrap-anywhere">{b.name}</span>}
              meta={manage ? whoUses(b) : b.host}
              action={
                manage && (
                  <TextButton
                    className="text-brand-ink"
                    aria-label={`Change access to ${b.name}`}
                    onClick={() => setChanging(b)}
                  >
                    Change
                  </TextButton>
                )
              }
            />
          ))}
        </List>
      )}
      {changing && <AccessDialog box={changing} onClose={() => setChanging(null)} />}
    </Section>
  )
}
