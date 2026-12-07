"use client"

import { useQuery } from "@tanstack/react-query"
import type { Selection } from "@workspace/contract"
import { selectionIds } from "@/lib/catalog"
import { orpc } from "@/lib/orpc"

/** Picked toolkit items and which of them are not installed yet. */
export function usePendingToolkit(selection: Selection) {
  const toolkit = useQuery(orpc.toolkit.get.queryOptions())
  const installed = new Set(toolkit.data ? selectionIds(toolkit.data.installed) : [])
  const wanted = selectionIds(selection)
  const todo = wanted.filter((id) => !installed.has(id))
  return { toolkit, installed, wanted, todo }
}

export const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`
