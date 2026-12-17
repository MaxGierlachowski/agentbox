"use client"

import { cn } from "@workspace/ui/lib/utils"
import { RadioGroup as RadioGroupPrimitive } from "radix-ui"
import type { ReactNode } from "react"

/** A way to give Hermes a model, as a radio card: logo, name, badge, one line, a ring on the right. */
export function ProviderOption({
  value,
  title,
  badge,
  description,
  icon,
}: {
  value: string
  title: string
  badge?: ReactNode
  description: ReactNode
  icon: ReactNode
}) {
  return (
    <RadioGroupPrimitive.Item
      value={value}
      data-slot="provider-option"
      className="group flex w-full items-center gap-3 rounded-2xl border border-ob-hairline-strong bg-ob-surface-sunken p-4 text-left outline-none transition-colors hover:border-ob-brand/40 focus-visible:ring-3 focus-visible:ring-ob-brand/60 data-[state=checked]:border-ob-brand/70 data-[state=checked]:bg-ob-brand-soft data-[state=checked]:shadow-[0_0_0_1px_var(--ob-brand-soft),0_10px_40px_-20px_var(--ob-brand-glow)] sm:gap-4"
    >
      <span
        aria-hidden
        className="hidden size-10 shrink-0 items-center justify-center rounded-xl border border-ob-hairline bg-ob-stage sm:flex"
      >
        {icon}
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-[15px] text-ob-ink">{title}</span>
          {badge ? (
            <span className="rounded-full bg-ob-brand-soft px-2 py-0.5 font-medium text-[11px] text-ob-brand-ink">
              {badge}
            </span>
          ) : null}
        </span>
        <span className="text-ob-ink-muted text-sm">{description}</span>
      </span>
      <span
        aria-hidden
        className={cn(
          "flex size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-ob-hairline-strong group-data-[state=checked]:border-ob-brand",
        )}
      >
        <span className="size-2 scale-0 rounded-full bg-ob-brand transition-transform group-data-[state=checked]:scale-100" />
      </span>
    </RadioGroupPrimitive.Item>
  )
}

export function ProviderOptions({
  value,
  onValueChange,
  label,
  children,
}: {
  value: string
  onValueChange: (value: string) => void
  label: string
  children: ReactNode
}) {
  return (
    <RadioGroupPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      aria-label={label}
      className="grid gap-2.5"
    >
      {children}
    </RadioGroupPrimitive.Root>
  )
}
