"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { CatalogHit } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { Checkbox } from "@workspace/ui/components/checkbox"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { toast } from "@workspace/ui/components/sonner"
import { CatalogItemRow } from "@workspace/ui/composites/catalog-item"
import { CatalogSearch } from "@workspace/ui/composites/catalog-search"
import { BlocksIcon, PlugIcon, TerminalIcon } from "lucide-react"
import { useState } from "react"
import { selectionIds, toSelection, useCatalogHits, useToolkit } from "@/lib/catalog"
import { errorMessage } from "@/lib/errors"
import { client, orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

const GROUPS = [
  { kind: "mcp", title: "Apps it can use", icon: PlugIcon },
  { kind: "skill", title: "Things it knows how to do", icon: BlocksIcon },
  { kind: "cli", title: "Command line tools", icon: TerminalIcon },
] as const

/** Items of the base bundle; they come with every box, so nobody has to look through them. */
const BASIC = "Part of every box"

export function ToolkitStep() {
  const w = useWizard()
  const queryClient = useQueryClient()
  const suggestion = useQuery({
    ...orpc.catalog.suggest.queryOptions({
      input: { roles: w.state.roles, about: w.state.about || undefined, refine: false },
    }),
    staleTime: Infinity,
  })
  const toolkit = useToolkit()
  const apply = useMutation(orpc.toolkit.apply.mutationOptions())
  const [picked, setPicked] = useState<string[] | null>(null)
  const [extra, setExtra] = useState<CatalogHit[]>([])
  const [showBasics, setShowBasics] = useState(false)

  const saved = selectionIds(w.state.selection)
  const preset = saved.length
    ? saved
    : suggestion.data
      ? selectionIds(suggestion.data.selection)
      : []
  const selected = picked ?? preset
  const known = [...(suggestion.data?.items ?? []), ...extra]
  const hits = useCatalogHits(selected, known)
  const listed = [...new Set([...known.map((h) => h.id), ...selected])]
  const isBasic = (id: string) => hits.get(id)?.reason === BASIC
  const basics = listed.filter(isBasic)
  const installed = toolkit.data ? selectionIds(toolkit.data.installed) : []
  const todo = selected.filter((id) => !installed.includes(id))
  // Unticked: taken off the box, or out of the install that is still going on.
  const drop = preset.filter(
    (id) => !selected.includes(id) && (installed.includes(id) || toolkit.data?.run),
  )

  const toggle = (id: string) =>
    setPicked(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])

  /** Saves the picks; the box installs and removes in the background while the user goes on. */
  async function onContinue() {
    const selection = toSelection(selected)
    if (!todo.length && !drop.length) return w.advance({ selection })
    try {
      const run = await apply.mutateAsync({ add: todo, remove: drop })
      void queryClient.invalidateQueries({ queryKey: orpc.toolkit.key() })
      await w.advance({ selection, applyRunId: run.id })
    } catch (err) {
      toast.error("Could not change your tools", { description: errorMessage(err) })
    }
  }

  const row = (id: string) => {
    const hit = hits.get(id)
    const cb = `pick-${id}`
    if (!hit) return <Skeleton className="my-3 h-10" />
    return (
      <label htmlFor={cb} className="block cursor-pointer">
        <CatalogItemRow
          item={{ ...hit, reason: null }}
          action={
            <Checkbox
              id={cb}
              checked={selected.includes(id)}
              onCheckedChange={() => toggle(id)}
              aria-label={hit.name}
            />
          }
        />
      </label>
    )
  }

  return (
    <StepLayout
      title="Your toolkit"
      description="Picked for your work. Untick what you do not want. New tools install in the background, so you can go on right away."
      onContinue={onContinue}
      continueLabel={todo.length ? `Install ${todo.length} and continue` : "Continue"}
      continueDisabled={suggestion.isPending && !selected.length}
      pending={apply.isPending}
    >
      <CatalogSearch
        search={(q) => client.catalog.search({ q, roles: w.state.roles, limit: 20 })}
        selected={selected}
        onToggle={(item) => {
          if (!known.some((h) => h.id === item.id)) setExtra((e) => [...e, item])
          toggle(item.id)
        }}
      />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {GROUPS.map((group) => {
          const ids = listed.filter((id) => id.startsWith(`${group.kind}.`) && !isBasic(id))
          if (!ids.length && !suggestion.isPending) return null
          return (
            <section
              key={group.kind}
              aria-labelledby={`group-${group.kind}`}
              className="min-w-0 rounded-xl border bg-card"
            >
              <header className="flex items-center gap-2 border-b px-4 py-3">
                <group.icon className="size-4 text-muted-foreground" aria-hidden />
                <h2 id={`group-${group.kind}`} className="font-medium text-sm">
                  {group.title}
                </h2>
              </header>
              <ul className="divide-y px-4">
                {ids.length ? (
                  ids.map((id) => <li key={id}>{row(id)}</li>)
                ) : (
                  <li className="py-3">
                    <Skeleton className="h-10" />
                  </li>
                )}
              </ul>
            </section>
          )
        })}
      </div>
      {basics.length ? (
        <div className="text-muted-foreground text-sm">
          Plus {basics.length} basics on every box.{" "}
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            aria-expanded={showBasics}
            onClick={() => setShowBasics((s) => !s)}
          >
            {showBasics ? "Hide them" : "Show them"}
          </Button>
          {showBasics ? (
            <ul className="mt-3 divide-y rounded-xl border bg-card px-4 text-foreground">
              {basics.map((id) => (
                <li key={id}>{row(id)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </StepLayout>
  )
}
