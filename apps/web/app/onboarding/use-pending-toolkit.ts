"use client"

import type { Selection } from "@workspace/contract"
import { selectionIds, useToolkit } from "@/lib/catalog"

/** Picked toolkit items and which of them are neither installed nor known to be stuck. */
export function usePendingToolkit(selection: Selection) {
  const toolkit = useToolkit()
  const installed = new Set(toolkit.data ? selectionIds(toolkit.data.installed) : [])
  // The server leaves out picks that are no longer in the catalog.
  const known = toolkit.data ? selectionIds(toolkit.data.selection) : []
  const wanted = selectionIds(selection).filter((id) => known.includes(id))
  const issues = toolkit.data?.issues ?? []
  const todo = wanted.filter((id) => !installed.has(id) && !issues.some((i) => i.id === id))
  return { toolkit, installed, wanted, issues, todo }
}

export const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`
