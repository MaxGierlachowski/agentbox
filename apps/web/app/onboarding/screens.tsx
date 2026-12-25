"use client"

import type { OnboardingStep } from "@workspace/contract"
import { Skeleton } from "@workspace/ui/components/skeleton"
import dynamic from "next/dynamic"
import type { ComponentType } from "react"

const loading = () => <Skeleton className="h-64 w-full rounded-xl" />

/** One screen per setup step, loaded when it is opened: as a page, or inside the setup chat. */
export const screens: Record<OnboardingStep, ComponentType> = {
  ai: dynamic(() => import("./steps/ai").then((m) => m.AiStep), { loading }),
  role: dynamic(() => import("./steps/role").then((m) => m.RoleStep), { loading }),
  toolkit: dynamic(() => import("./steps/toolkit").then((m) => m.ToolkitStep), { loading }),
  soul: dynamic(() => import("./steps/soul").then((m) => m.SoulStep), { loading }),
  accounts: dynamic(() => import("./steps/accounts").then((m) => m.AccountsStep), { loading }),
  repos: dynamic(() => import("./steps/repos").then((m) => m.ReposStep), { loading }),
  agents: dynamic(() => import("./steps/agents").then((m) => m.AgentsStep), { loading }),
  browser: dynamic(() => import("./steps/browser").then((m) => m.BrowserStep), { loading }),
  apply: dynamic(() => import("./steps/apply").then((m) => m.ApplyStep), { loading }),
}
