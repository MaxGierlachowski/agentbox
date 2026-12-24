"use client"

import { Button } from "@workspace/ui/components/button"
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@workspace/ui/components/command"
import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/popover"
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react"
import { useState } from "react"

/** Pick a model by typing: OpenRouter alone has hundreds. */
export function ModelPicker({
  id,
  models,
  value,
  onChange,
}: {
  id: string
  models: string[]
  value: string | null
  onChange: (model: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={!models.length}
          className="w-full min-w-0 justify-between font-normal"
        >
          <span className="truncate">{value ?? "Pick a model"}</span>
          <ChevronsUpDownIcon className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-0">
        <Command>
          <CommandInput placeholder="Search models" />
          <CommandList>
            <CommandEmpty>No model found.</CommandEmpty>
            {models.map((m) => (
              <CommandItem
                key={m}
                value={m}
                onSelect={() => {
                  onChange(m)
                  setOpen(false)
                }}
              >
                <span className="min-w-0 flex-1 truncate">{m}</span>
                {m === value ? <CheckIcon /> : null}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
