import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import { CheckIcon } from "lucide-react"

export const toggle = (list: readonly string[], item: string) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item]

/** An answer that can be tapped on and off. */
export function Choice({
  on,
  children,
  className,
  ...props
}: { on: boolean } & React.ComponentProps<typeof Button>) {
  return (
    <Button
      variant="outline"
      aria-pressed={on}
      className={cn(
        "h-auto min-h-9 max-w-full whitespace-normal rounded-2xl px-3.5 py-1.5 text-left font-normal aria-pressed:border-primary aria-pressed:bg-primary/10",
        className,
      )}
      {...props}
    >
      {on ? <CheckIcon aria-hidden /> : null}
      {children}
    </Button>
  )
}
