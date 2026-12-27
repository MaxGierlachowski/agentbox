"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "@workspace/ui/components/sonner"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import { type FormEvent, useState } from "react"
import { Field, Notice, TextField } from "@/components/field"
import { Section } from "@/components/section"
import { TextButton } from "@/components/text-button"
import { errorMessage } from "@/lib/errors"
import { type Text, t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"
import {
  MAX_ASSISTANTS,
  MAX_ROUTINES,
  REPEATS,
  type Repeat,
  type Routine,
  TEMPLATE_ROLES,
  type TemplateRole,
  type TemplateText,
} from "@/lib/templates"

/** What the editor starts with; without an id it becomes a new template. */
export type Draft = TemplateText & { id?: string }

const ROLES = Object.entries(TEMPLATE_ROLES) as [TemplateRole, Text][]
const MAX_ROLES = 3

export function TemplateEditor({
  draft,
  shared,
  onClose,
}: {
  draft: Draft
  /** Came with a link somebody sent. */
  shared: boolean
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(draft)
  const [touched, setTouched] = useState(false)
  const set = (patch: Partial<Draft>) => setValue((v) => ({ ...v, ...patch }))
  const { name, description, roles, instructions, firstTask } = value

  // A row nobody filled in is not an error.
  const assistants = value.assistants.filter((a) => a.name.trim() || a.purpose.trim())
  const complete = assistants.every((a) => a.name.trim() && a.purpose.trim())
  const routines = value.routines.filter((r) => r.name.trim() || r.prompt.trim())
  const planned = routines.every((r) => r.name.trim() && r.prompt.trim() && r.time)

  const save = useMutation({
    mutationFn: () => client.templates.save({ ...value, assistants, routines }),
    onSuccess: async () => {
      toast.success(t("Template saved."))
      await queryClient.invalidateQueries({ queryKey: orpc.templates.key() })
      onClose()
    },
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (name.trim() && roles.length > 0 && complete && planned) save.mutate()
  }

  return (
    <Section
      title={draft.id ? t("Edit template") : t("New template")}
      description={t("A new box starts with this. You can still change everything on the box.")}
    >
      {shared && (
        <Notice>
          {t(
            "This template came with a link. Read it before you save it: Ace will work by it on your boxes.",
          )}
        </Notice>
      )}
      <form noValidate onSubmit={submit} className="flex max-w-2xl flex-col gap-5">
        <Field
          label={t("Name")}
          autoFocus
          maxLength={40}
          placeholder={t("Monthly close")}
          value={name}
          onChange={(e) => set({ name: e.target.value })}
          error={touched && !name.trim() ? t("Enter a name.") : null}
        />
        <Field
          label={t("Short description")}
          hint={t("Optional")}
          maxLength={120}
          value={description}
          onChange={(e) => set({ description: e.target.value })}
        />
        <fieldset>
          <legend className="mb-2.5 font-medium text-[13.5px]">
            {t("What is it for? Ace gets the tools for it.")}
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
                  {t(label)}
                </button>
              )
            })}
          </div>
          {touched && roles.length === 0 && (
            <p role="alert" className="mt-2 text-[13px] text-danger">
              {t("Pick at least one.")}
            </p>
          )}
        </fieldset>
        <TextField
          label={t("How should Ace work on this box?")}
          hint={t("Rules, tone, where things are. Do not write passwords or keys here.")}
          maxLength={2000}
          rows={6}
          value={instructions}
          onChange={(e) => set({ instructions: e.target.value })}
        />
        <Assistants value={value.assistants} onChange={(assistants) => set({ assistants })} />
        {touched && !complete && (
          <p role="alert" className="text-[13px] text-danger">
            {t("Every assistant needs a name and a job.")}
          </p>
        )}
        <Routines value={value.routines} onChange={(routines) => set({ routines })} />
        {touched && !planned && (
          <p role="alert" className="text-[13px] text-danger">
            {t("Every routine needs a name, a task and a time.")}
          </p>
        )}
        <TextField
          label={t("First task")}
          hint={t("Optional. It waits in the chat at the end of the setup until you send it.")}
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
            {t("Save template")}
          </ShimmerButton>
          <ShimmerButton type="button" tone="ghost" onClick={onClose}>
            {t("Cancel")}
          </ShimmerButton>
        </div>
      </form>
    </Section>
  )
}

type Assistant = TemplateText["assistants"][number]

function Assistants({
  value,
  onChange,
}: {
  value: Assistant[]
  onChange: (value: Assistant[]) => void
}) {
  const change = (index: number, patch: Partial<Assistant>) =>
    onChange(value.map((a, i) => (i === index ? { ...a, ...patch } : a)))
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 font-medium text-[13.5px]">{t("Extra assistants")}</legend>
      <p className="text-[12.5px] text-ink-faint">
        {t("Optional. Each one does a single job next to Ace, for example check invoices.")}
      </p>
      {value.map((a, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and never change places
          key={i}
          className="flex flex-col gap-4 rounded-2xl border border-hairline p-4"
        >
          <Field
            label={t("Name of assistant {n}", { n: i + 1 })}
            maxLength={40}
            placeholder={t("Invoice checker")}
            value={a.name}
            onChange={(e) => change(i, { name: e.target.value })}
          />
          <TextField
            label={t("What does it do?")}
            maxLength={300}
            value={a.purpose}
            onChange={(e) => change(i, { purpose: e.target.value })}
          />
          <TextButton
            danger
            className="self-start"
            aria-label={t("Remove {name}", { name: a.name || t("assistant {n}", { n: i + 1 }) })}
            onClick={() => onChange(value.filter((_, at) => at !== i))}
          >
            {t("Remove")}
          </TextButton>
        </div>
      ))}
      {value.length < MAX_ASSISTANTS && (
        <TextButton
          className="self-start"
          onClick={() => onChange([...value, { name: "", purpose: "" }])}
        >
          {t("Add an assistant")}
        </TextButton>
      )}
    </fieldset>
  )
}

const newRoutine = (): Routine => ({
  name: "",
  prompt: "",
  repeat: "weekly",
  time: "08:00",
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
})

function Routines({ value, onChange }: { value: Routine[]; onChange: (value: Routine[]) => void }) {
  const change = (index: number, patch: Partial<Routine>) =>
    onChange(value.map((r, i) => (i === index ? { ...r, ...patch } : r)))
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 font-medium text-[13.5px]">{t("Routines")}</legend>
      <p className="text-[12.5px] text-ink-faint">
        {t(
          "Optional. Ace does these on its own once the setup is done and puts the result into the inbox. Each run uses the AI account of the box.",
        )}
      </p>
      {value.map((r, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and never change places
          key={i}
          className="flex flex-col gap-4 rounded-2xl border border-hairline p-4"
        >
          <Field
            label={t("Name of routine {n}", { n: i + 1 })}
            maxLength={40}
            placeholder={t("Cash overview")}
            value={r.name}
            onChange={(e) => change(i, { name: e.target.value })}
          />
          <TextField
            label={t("What should Ace do?")}
            maxLength={500}
            placeholder={t(
              "Read the bank exports of last week and list what came in, what went out and what is overdue.",
            )}
            value={r.prompt}
            onChange={(e) => change(i, { prompt: e.target.value })}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-2 font-medium text-[13.5px]">
              {t("How often?")}
              <select
                value={r.repeat}
                onChange={(e) => change(i, { repeat: e.target.value as Repeat })}
                className="h-12 rounded-xl border border-hairline-strong bg-surface-sunken px-4 font-normal text-[15px] text-ink focus-visible:border-brand"
              >
                {Object.entries(REPEATS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </label>
            <Field
              label={t("When?")}
              hint={r.timezone.replaceAll("_", " ")}
              type="time"
              value={r.time}
              onChange={(e) => change(i, { time: e.target.value })}
            />
          </div>
          <TextButton
            danger
            className="self-start"
            aria-label={t("Remove {name}", { name: r.name || t("routine {n}", { n: i + 1 }) })}
            onClick={() => onChange(value.filter((_, at) => at !== i))}
          >
            {t("Remove")}
          </TextButton>
        </div>
      ))}
      {value.length < MAX_ROUTINES && (
        <TextButton className="self-start" onClick={() => onChange([...value, newRoutine()])}>
          {t("Add a routine")}
        </TextButton>
      )}
    </fieldset>
  )
}
