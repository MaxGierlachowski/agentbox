import { cn } from "@workspace/ui/lib/utils"

/** A quiet action that looks like text, with a full size touch target on a phone. */
export function TextButton({
  danger,
  className,
  ...props
}: React.ComponentProps<"button"> & { danger?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        "min-h-11 cursor-pointer rounded text-[13px] text-ink-muted underline-offset-4 hover:text-ink hover:underline disabled:opacity-50 sm:min-h-6",
        danger && "text-danger hover:text-danger",
        className,
      )}
      {...props}
    />
  )
}
