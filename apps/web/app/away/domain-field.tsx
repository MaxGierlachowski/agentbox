"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { type DoorCheck, DoorDomain, type SignInDoor } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible"
import { Input } from "@workspace/ui/components/input"
import { Spinner } from "@workspace/ui/components/spinner"
import { CopyField } from "@workspace/ui/composites/copy-field"
import { ChevronDownIcon, CircleCheckIcon } from "lucide-react"
import { type FormEvent, useState } from "react"
import { FormError } from "@/components/form-error"
import { SETUP_INPUT, SETUP_LABEL } from "@/components/setup-stage"
import { errorMessage } from "@/lib/errors"
import { type Text, t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"

const MISSING: Record<Exclude<DoorCheck["result"], "ok">, Text> = {
  name: "There is no address for this name yet. Add it at your domain provider; it can take some minutes until it is known everywhere.",
  unreachable:
    "Nothing answers at this address. Is your proxy or tunnel running, and is port 443 open there?",
  certificate:
    "The certificate is not valid for this domain. Phones refuse to connect then. Get one for it in your proxy.",
  other:
    "Something else answers at this address, not this box. Check the target in your proxy, and that it passes on the name of the domain.",
}

/** People paste the whole address. */
const domainIn = (typed: string) =>
  typed
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/[/:].*$/, "")

/** Saves the owner's domain and says what is still missing until it leads to this box. */
export function DomainField({ door }: { door: SignInDoor }) {
  const queryClient = useQueryClient()
  const [typed, setTyped] = useState(door.domain ?? "")
  const [invalid, setInvalid] = useState(false)
  const domain = domainIn(typed)
  const removes = door.domain !== null && domain === ""

  const save = useMutation({
    mutationFn: async (next: string | null) => {
      const saved = await client.signin.saveDoor({ domain: next })
      queryClient.setQueryData(orpc.signin.door.queryKey(), saved)
      return next && client.signin.checkDoor()
    },
  })
  const check = save.data || null

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const wrong = !removes && !DoorDomain.safeParse(domain).success
    setInvalid(wrong)
    if (!wrong) save.mutate(domain || null)
  }

  const problem = invalid
    ? t("Enter a domain such as box.example.org.")
    : save.error
      ? errorMessage(save.error)
      : check && check.result !== "ok"
        ? t(MISSING[check.result])
        : null

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-3">
      <div className="space-y-2">
        <label htmlFor="domain" className={SETUP_LABEL}>
          {t("Your domain")}{" "}
          <span className="font-normal text-ob-ink-muted">({t("Optional")})</span>
        </label>
        <Input
          id="domain"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value)
            setInvalid(false)
            save.reset()
          }}
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="box.example.org"
          aria-invalid={invalid}
          className={SETUP_INPUT}
        />
      </div>
      <div aria-live="polite">
        <FormError message={problem} />
        {check?.result === "ok" ? (
          <p className="flex gap-2 text-ob-ink text-sm">
            <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-ob-live" aria-hidden />
            {t("It works. On a new device, enter {domain} as server.", { domain: door.domain })}
          </p>
        ) : null}
      </div>
      <Targets targets={door.targets} domain={domain || "box.example.org"} />
      <Button
        type="submit"
        variant="outline"
        className="h-10 w-full rounded-full"
        disabled={(!domain && !removes) || save.isPending}
      >
        {save.isPending ? <Spinner /> : null}
        {removes ? t("Remove") : t("Save and check")}
      </Button>
    </form>
  )
}

function Targets({
  targets: { lan, local },
  domain,
}: Pick<SignInDoor, "targets"> & { domain: string }) {
  return (
    <Collapsible className="text-ob-ink-muted text-sm">
      <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded-md text-left text-ob-ink outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {t("How to lead the domain to this box")}
        <ChevronDownIcon
          className="size-4 transition-transform group-data-[state=open]:rotate-180"
          aria-hidden
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 pt-3">
        <p>
          {t(
            "Your proxy or tunnel needs a valid certificate for the domain and one of these targets. The box opens no port for it, and below the domain it only answers the sign in.",
          )}
        </p>
        {lan ? <Target name="From another computer in your network" value={lan} /> : null}
        <Target name="On the box itself, for a tunnel" value={local} />
        <Example name="Caddy" text={caddy(lan ?? local)} />
        <Example name="nginx" text={nginx(lan ?? local, domain)} />
        <Example name="Cloudflare Tunnel" text={`service: ${local}`} />
      </CollapsibleContent>
    </Collapsible>
  )
}

const Target = ({ name, value }: { name: Text; value: string }) => (
  <div className="space-y-1">
    <p>{t(name)}</p>
    <CopyField value={value} copyLabel={t("Copy")} />
  </div>
)

const Example = ({ name, text }: { name: string; text: string }) => (
  <div className="space-y-1">
    <p>{name}</p>
    <pre className="whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 font-mono text-xs">
      {text}
    </pre>
  </div>
)

// The box has a certificate of its own in the network, which the proxy cannot check.
// Towards https Caddy sends the box's own address as Host, and the domain would open all of the box.
const caddy = (target: string) =>
  target.startsWith("https:")
    ? `reverse_proxy ${target} {\n  header_up Host {hostport}\n  transport http {\n    tls_insecure_skip_verify\n  }\n}`
    : `reverse_proxy ${target}`
// The name is written out: with $host, whoever sends another name would get all of the box.
const nginx = (target: string, domain: string) =>
  `proxy_pass ${target};\nproxy_set_header Host ${domain};`
