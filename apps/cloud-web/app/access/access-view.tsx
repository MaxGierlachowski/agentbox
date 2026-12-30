"use client"

import type { Box, Me } from "@workspace/cloud-contract"
import { Box as BoxIcon } from "lucide-react"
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
import { t } from "@/lib/i18n"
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
      crumb={t("Access")}
      title={t("Access")}
      description={t("Who works with you, and on which box. People are free, you pay per box.")}
    >
      {(me) => (
        // Another team starts with fresh forms.
        <div key={me.team.id} className="flex flex-col gap-[18px]">
          <People
            me={me}
            description={t("Members use boxes. Admins also manage boxes, access and billing.")}
          />
          {canManage(me) && <Invite />}
          <BoxAccess me={me} />
          <InTheBox
            text={t(
              "Access here decides which people get into a box. Which phones and computers are paired, and what Ace may do on his own, you set in the box.",
            )}
            links={[
              [t("People and their rights"), "members"],
              [t("Phone and devices"), "devices"],
              [t("What Ace may do"), "bot"],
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
  if (!access) return t("Everybody in the team")
  return access.length === 0
    ? t("Only you and admins")
    : t("Admins and {count}", { count: plural(access.length, "chosen member") })
}

function BoxAccess({ me }: { me: Me }) {
  const boxes = useBoxes()
  const [changing, setChanging] = useState<Box | null>(null)
  const manage = canManage(me)
  const shown = boxes.data?.filter((b) => !isDeleting(b)) ?? []
  return (
    <Section
      title={t("Access to boxes")}
      description={
        manage
          ? t("Only you and admins can use a new box until you share it with the team.")
          : t("The boxes you can use. An admin of the team can change that.")
      }
    >
      {boxes.isSuccess && shown.length === 0 ? (
        <p className="text-ink-muted text-sm">
          {t("No box yet.")}{" "}
          {manage && (
            <Link href="/new" className="text-brand-ink underline underline-offset-4">
              {t("Configure your box")}
            </Link>
          )}
        </p>
      ) : (
        <List loading={boxes.isPending} error={boxes.isLoadingError ? boxes.error : null}>
          {shown.map((b) => (
            <Row
              key={b.id}
              icon={<BoxIcon aria-hidden className="size-4" />}
              title={<span className="wrap-anywhere">{b.name}</span>}
              meta={manage ? whoUses(b) : b.host}
              action={
                manage && (
                  <TextButton
                    className="text-brand-ink"
                    aria-label={t("Change access to {name}", { name: b.name })}
                    onClick={() => setChanging(b)}
                  >
                    {t("Change")}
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
