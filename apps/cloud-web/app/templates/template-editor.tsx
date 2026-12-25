"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "@workspace/ui/components/sonner"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import { type FormEvent, useState } from "react"
import { Field, Notice, TextField } from "@/components/field"
import { Section } from "@/components/section"
import { errorMessage } from "@/lib/errors"
import { client, orpc } from "@/lib/orpc"
import { TEMPLATE_ROLES, type TemplateRole, type TemplateText } from "@/lib/templates"

/** What the editor starts with; without an id it becomes a new template. */
export type Draft = TemplateText & { id?: string }

const ROLES = Object.entries(TEMPLATE_ROLES) as [TemplateRole, string][]
const MAX_ROLES = 3

export function TemplateEditor({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(draft)
  const [touched, setTouched] = useState(false)
  const set = (patch: Partial<Draft>) => setValue((v) => ({ ...v, ...patch }))
  const { name, description, roles, instructions, firstTask } = value

  const save = useMutation({
    mutationFn: () => client.templates.save(value),
    onSuccess: async () => {
      toast.success("Template saved.")
      await queryClient.invalidateQueries({ queryKey: orpc.templates.key() })
      onClose()
    },
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (name.trim() && roles.length > 0) save.mutate()
  }

  return (
    <Section
      title={draft.id ? "Edit template" : "New template"}
      description="A new box starts with this. You can still change everything on the box."
    >
      <form noValidate onSubmit={submit} className="flex max-w-2xl flex-col gap-5">
        <Field
          label="Name"
          autoFocus
          maxLength={40}
          placeholder="Monthly close"
          value={name}
          onChange={(e) => set({ name: e.target.value })}
          error={touched && !name.trim() ? "Enter a name." : null}
        />
        <Field
          label="Short description"
          hint="Optional"
          maxLength={120}
          value={description}
          onChange={(e) => set({ description: e.target.value })}
        />
        <fieldset>
          <legend className="mb-2.5 font-medium text-[13.5px]">
            What is it for? Ace gets the tools for it.
          </legend>
          <div className="flex flex-wrap gap-2">
            {ROLES.map(([id, label]) => {
              const on = roles.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={on}
                  disabled={!on && roles.length >= MAX_ROLES}
                  onClick={() =>
                    set({ roles: on ? roles.filter((r) => r !== id) : [...roles, id] })
                  }
                  className={cn(
                    "cursor-pointer rounded-full border border-hairline-strong px-3.5 py-1.5 text-[13.5px] text-ink-muted transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-50",
                    on && "border-brand bg-brand-soft text-ink",
                  )}
                >
                  {label}
                </button>
              )
            })}
          </div>
          {touched && roles.length === 0 && (
            <p role="alert" className="mt-2 text-[13px] text-danger">
              Pick at least one.
            </p>
          )}
        </fieldset>
        <TextField
          label="How should Ace work on this box?"
          hint="Rules, tone, where things are. Do not write passwords or keys here."
          maxLength={2000}
          rows={6}
          value={instructions}
          onChange={(e) => set({ instructions: e.target.value })}
        />
        <TextField
          label="First task"
          hint="Optional. It is filled in at the end of the setup, nothing starts on its own."
          maxLength={500}
          value={firstTask}
          onChange={(e) => set({ firstTask: e.target.value })}
        />
        {save.error && (
          <Notice tone="danger" role="alert">
            {errorMessage(save.error)}
          </Notice>
        )}
        <div className="flex flex-wrap gap-3">
          <ShimmerButton type="submit" loading={save.isPending}>
            Save template
          </ShimmerButton>
          <ShimmerButton type="button" tone="ghost" onClick={onClose}>
            Cancel
          </ShimmerButton>
        </div>
      </form>
    </Section>
  )
}
