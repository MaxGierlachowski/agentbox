"use client"

import { useQuery } from "@tanstack/react-query"
import type { SetupArea } from "@workspace/contract"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { cn } from "@workspace/ui/lib/utils"
import {
  BlocksIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyRoundIcon,
  type LucideIcon,
  MailIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
} from "lucide-react"
import Link from "next/link"
import { setupHref } from "@/lib/onboarding"
import { orpc } from "@/lib/orpc"

/** The forms of this console; the rest of the setup is in Agentbox itself. */
type AreaId = Exclude<SetupArea["id"], "you" | "routines">

const AREAS: Record<AreaId, { title: string; hint: string; icon: LucideIcon }> = {
  ai: { title: "AI account", hint: "What Ace thinks with", icon: KeyRoundIcon },
  repos: {
    title: "Code and projects",
    hint: "Connect GitHub, GitLab or Bitbucket and bring your projects",
    icon: GitBranchIcon,
  },
  accounts: {
    title: "Apps and services",
    hint: "Mail, calendar, Slack, Notion and more",
    icon: MailIcon,
  },
  toolkit: { title: "Skills and tools", hint: "What Ace can do", icon: BlocksIcon },
  soul: {
    title: "How Ace works",
    hint: "Tell Ace how you like things done",
    icon: SlidersHorizontalIcon,
  },
  agents: { title: "Extra assistants", hint: "Specialists for one job", icon: BotIcon },
  browser: {
    title: "Browser logins",
    hint: "Sign in once, Ace uses the same browser",
    icon: GlobeIcon,
  },
  devices: { title: "Phone and devices", hint: "Take Ace with you", icon: SmartphoneIcon },
}

/** "GitHub @ada, shop, web and 4 more" */
function summary(names: string[]) {
  const more = names.length - 3
  return names.slice(0, 3).join(", ") + (more > 0 ? ` and ${more} more` : "")
}

const hasForm = (area: SetupArea): area is SetupArea & { id: AreaId } => area.id in AREAS

export const useSetupAreas = () =>
  useQuery({
    ...orpc.onboarding.overview.queryOptions({ input: { all: true } }),
    select: (areas) => areas.filter(hasForm),
  })

/** "Set up your Agentbox": every part of the setup with its state, each one tap away. */
export function SetupList({ from, className }: { from?: "apply"; className?: string }) {
  const areas = useSetupAreas()
  if (areas.isError)
    return <p className="text-muted-foreground text-sm">Could not load what is set up.</p>
  if (!areas.data) return <Skeleton className="h-64 w-full" />
  return (
    <ul className={cn("grid gap-x-3 sm:grid-cols-2", className)} data-testid="setup-list">
      {areas.data.map(({ id, done, names }) => {
        const { title, hint, icon: Icon } = AREAS[id]
        return (
          <li key={id}>
            <Link
              href={setupHref(id, from)}
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cn(
                  "flex size-9 shrink-0 items-center justify-center rounded-lg border [&_svg]:size-4",
                  done && "border-emerald-600/40 text-emerald-700 dark:text-emerald-400",
                )}
              >
                {done ? <CheckIcon aria-hidden /> : <Icon aria-hidden />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-sm">{title}</span>
                <span className="block truncate text-muted-foreground text-xs">
                  {summary(names) || (done ? "Set up" : hint)}
                </span>
              </span>
              <span className="text-muted-foreground text-xs">{done ? "Change" : "Set up"}</span>
              <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
