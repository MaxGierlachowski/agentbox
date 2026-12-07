"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { BOX_LOCATIONS, BOX_SIZES, BoxLocation, type BoxSize } from "@workspace/cloud-contract"
import { Alert, AlertDescription } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { RadioGroup, RadioGroupItem } from "@workspace/ui/components/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import { Spinner } from "@workspace/ui/components/spinner"
import { CircleAlertIcon } from "lucide-react"
import { type FormEvent, useState } from "react"
import { COUNTRY, specOf } from "../lib/boxes"
import { errorMessage, orpc } from "../lib/orpc"

export function CreateBoxDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState("")
  const [location, setLocation] = useState<BoxLocation>("fsn1")
  const [size, setSize] = useState<BoxSize>("standard")
  const create = useMutation(
    orpc.boxes.create.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: orpc.key() })
        onOpenChange(false)
        setName("")
      },
    }),
  )

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    create.mutate({ name, location, size })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) create.reset()
        onOpenChange(o)
      }}
    >
      <DialogContent>
        <form onSubmit={onSubmit} className="grid gap-6">
          <DialogHeader>
            <DialogTitle>New box</DialogTitle>
            <DialogDescription>
              A server of your own with agentbox installed. Ready in about two minutes.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            {create.error ? (
              <Alert variant="destructive">
                <CircleAlertIcon />
                <AlertDescription>{errorMessage(create.error)}</AlertDescription>
              </Alert>
            ) : null}
            <Field>
              <FieldLabel htmlFor="box-name">Name</FieldLabel>
              <Input
                id="box-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My box"
                maxLength={60}
                autoComplete="off"
                required
              />
            </Field>
            <FieldSet>
              <FieldLegend variant="label">Location</FieldLegend>
              <RadioGroup
                value={location}
                onValueChange={(v) => setLocation(BoxLocation.parse(v))}
                className="grid-cols-1 sm:grid-cols-3"
              >
                {BoxLocation.options.map((l) => (
                  <FieldLabel key={l} htmlFor={`loc-${l}`}>
                    <Field orientation="horizontal">
                      <FieldContent>
                        <FieldTitle>{BOX_LOCATIONS[l]}</FieldTitle>
                        <FieldDescription>{COUNTRY[l]}</FieldDescription>
                      </FieldContent>
                      <RadioGroupItem value={l} id={`loc-${l}`} />
                    </Field>
                  </FieldLabel>
                ))}
              </RadioGroup>
            </FieldSet>
            <Field>
              <FieldLabel htmlFor="box-size">Size</FieldLabel>
              <Select value={size} onValueChange={(v) => setSize(v as BoxSize)}>
                <SelectTrigger id="box-size" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(BOX_SIZES).map(([id, s]) => (
                    <SelectItem key={id} value={id}>
                      {s.label} · {specOf(id as BoxSize)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? <Spinner /> : null}
              Create box
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
