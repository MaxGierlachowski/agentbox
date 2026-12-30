"use client"

import { useMutation, useQuery } from "@tanstack/react-query"
import type { RelayCheck } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible"
import { Input } from "@workspace/ui/components/input"
import { Spinner } from "@workspace/ui/components/spinner"
import { ChevronDownIcon } from "lucide-react"
import { type FormEvent, useState } from "react"
import { FormError } from "@/components/form-error"
import { SETUP_INPUT, SETUP_LABEL } from "@/components/setup-stage"
import { errorMessage } from "@/lib/errors"
import { type Text, t, tx } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"

const GUIDE = "https://github.com/MaxGierlachowski/agentbox/blob/main/docs/own-relay.md"
const PROBLEM: Record<Exclude<RelayCheck, "ok">, Text> = {
  unreachable:
    "No relay answers at this address. Check the address and whether the server is running.",
  refused: "The relay answers, but does not let your box in. Check the access key.",
}

/** The relay for connections from outside: the public one, or the owner's. Nothing to choose on a Cloud box. */
export function RelayField() {
  const settings = useQuery(orpc.relay.settings.queryOptions())
  const [url, setUrl] = useState<string>()
  const [token, setToken] = useState("")
  const save = useMutation({
    mutationFn: (relay: { url: string; token?: string } | null) => client.relay.save({ relay }),
    onSuccess: ({ result }) => {
      if (result !== "ok") return
      setUrl(undefined)
      setToken("")
      return settings.refetch()
    },
  })
  if (!settings.data || settings.data.managed) return null
  const saved = settings.data
  const typed = url ?? saved.url ?? ""

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    save.mutate({ url: typed, ...(token && { token }) })
  }

  const result = save.data?.result
  const problem = save.error
    ? errorMessage(save.error)
    : result && result !== "ok"
      ? t(PROBLEM[result])
      : null

  return (
    <Collapsible className="text-ob-ink-muted text-sm">
      <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded-md text-left text-ob-ink outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {t("Use a relay of your own")}
        <ChevronDownIcon
          className="size-4 transition-transform group-data-[state=open]:rotate-180"
          aria-hidden
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-3">
        <form onSubmit={onSubmit} noValidate className="space-y-3">
          <p>
            {tx(
              "Your devices find this box through a relay. It only passes on encrypted data. The public one is the default, so you do not have to do anything here. {guide}",
              {
                guide: (
                  <a href={GUIDE} target="_blank" rel="noreferrer" className="underline">
                    {t("How to set up your own")}
                  </a>
                ),
              },
            )}
          </p>
          <div className="space-y-2">
            <label htmlFor="relay-url" className={SETUP_LABEL}>
              {t("Address of the relay")}
            </label>
            <Input
              id="relay-url"
              value={typed}
              onChange={(e) => setUrl(e.target.value)}
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="https://relay.example.com"
              className={SETUP_INPUT}
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="relay-token" className={SETUP_LABEL}>
              {t("Access key")}
            </label>
            <Input
              id="relay-token"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete="off"
              placeholder={
                saved.hasToken
                  ? t("Saved. Leave empty to keep it.")
                  : t("Only if your relay asks for one")
              }
              className={SETUP_INPUT}
            />
          </div>
          <div aria-live="polite">
            <FormError message={problem} />
            {result === "ok" && !save.isPending ? (
              <p className="text-ob-ink">
                {saved.url
                  ? t("Saved. This box now uses your relay.")
                  : t("Saved. This box now uses the public relay.")}
              </p>
            ) : null}
          </div>
          <Button
            type="submit"
            variant="outline"
            className="h-10 w-full rounded-full"
            disabled={!typed.trim() || save.isPending}
          >
            {save.isPending ? <Spinner /> : null}
            {t("Save and check")}
          </Button>
          {saved.url ? (
            <Button
              type="button"
              variant="ghost"
              className="h-10 w-full rounded-full"
              disabled={save.isPending}
              onClick={() => save.mutate(null)}
            >
              {t("Use the public relay")}
            </Button>
          ) : null}
        </form>
      </CollapsibleContent>
    </Collapsible>
  )
}
