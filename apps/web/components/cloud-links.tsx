"use client"

import { useQuery } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import { CreditCardIcon } from "lucide-react"
import { orpc } from "@/lib/orpc"

/** The dashboard of Agentbox Cloud; null on a self hosted box, which has none. */
export const useCloudLinks = () =>
  useQuery({ ...orpc.system.cloud.queryOptions(), staleTime: Number.POSITIVE_INFINITY }).data

/** The way back to the subscription while the box is set up. */
export function CloudStageLink() {
  const cloud = useCloudLinks()
  if (!cloud) return null
  return (
    <a
      href={cloud.dashboard}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Billing and server"
      className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-ob-ink-muted text-sm outline-none transition-colors hover:text-ob-ink focus-visible:ring-3 focus-visible:ring-ob-brand/60"
    >
      <CreditCardIcon className="size-4" />
      <span className="hidden md:inline">Billing and server</span>
    </a>
  )
}

export function CloudCard({ links }: { links: NonNullable<ReturnType<typeof useCloudLinks>> }) {
  const buttons = [
    { href: links.dashboard, label: "Open the dashboard" },
    { href: links.billing, label: "Billing and invoices" },
    { href: links.newBox, label: "Add another box" },
  ]
  return (
    <Card>
      <CardHeader>
        <CardTitle>This box runs on Agentbox Cloud</CardTitle>
        <CardDescription>
          The settings here belong to this box. Your card, invoices, backups and the server are in
          the Agentbox Cloud dashboard.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        {buttons.map(({ href, label }) => (
          <Button key={href} asChild variant="outline">
            <a href={href} target="_blank" rel="noopener noreferrer">
              {label}
            </a>
          </Button>
        ))}
      </CardContent>
    </Card>
  )
}
