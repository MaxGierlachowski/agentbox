"use client"

import type { Voucher } from "@workspace/cloud-contract"
import { useState } from "react"
import { Field } from "@/components/field"
import { TextButton } from "@/components/text-button"
import { t } from "@/lib/i18n"

/** One quiet line until somebody has a code. */
export function VoucherField({
  value,
  onChange,
  onApply,
  applied,
  checking,
  error,
}: {
  value: string
  onChange: (code: string) => void
  onApply: (code: string) => void
  applied: Voucher | null
  checking: boolean
  error: string | null
}) {
  const [open, setOpen] = useState(value !== "")
  if (!open)
    return (
      <TextButton
        className="self-start text-brand-ink max-sm:order-last"
        onClick={() => setOpen(true)}
      >
        {t("I have a voucher code")}
      </TextButton>
    )
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        onApply(value)
      }}
      className="flex flex-col gap-1.5 max-sm:order-last"
    >
      <Field
        label={t("Voucher code")}
        name="voucher"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={100}
        autoFocus={value === ""}
        value={value}
        readOnly={applied !== null}
        onChange={(e) => onChange(e.target.value)}
        error={error}
        suffix={
          applied ? (
            <TextButton onClick={() => onApply("")}>{t("Remove")}</TextButton>
          ) : (
            <TextButton type="submit" className="text-brand-ink" disabled={checking}>
              {checking ? t("Checking") : t("Apply")}
            </TextButton>
          )
        }
      />
      <p role="status" className="text-[13px] text-ink-muted empty:hidden">
        {applied && voucherText(applied)}
      </p>
    </form>
  )
}

/** What the code is worth, in words. */
function voucherText({ duration, months, todayCents }: Voucher) {
  const free = todayCents === 0
  if (duration === "forever")
    return free
      ? t("Your box is free, for good. You do not need a card.")
      : t("The lower price stays for good.")
  const count = duration === "once" ? 1 : (months ?? 1)
  if (count === 1)
    return free ? t("Your first month is free.") : t("The lower price is for the first month.")
  return free
    ? t("Your first {count} months are free.", { count })
    : t("The lower price is for the first {count} months.", { count })
}
