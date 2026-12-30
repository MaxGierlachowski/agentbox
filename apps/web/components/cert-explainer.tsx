"use client"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible"
import { ChevronDownIcon, ShieldAlertIcon } from "lucide-react"
import { t, tx } from "@/lib/i18n"

/**
 * Why the browser warned about the certificate, and how to check it is really this box. A `guest` has
 * no console to compare it with.
 */
export function CertExplainer({ guest = false }: { guest?: boolean }) {
  return (
    <Collapsible className="rounded-xl border bg-card/60 text-sm">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ShieldAlertIcon className="size-4 text-muted-foreground" aria-hidden />
        {t("Did your browser warn about the certificate?")}
        <ChevronDownIcon
          className="ml-auto size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
          aria-hidden
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 px-4 pb-4 text-muted-foreground">
        <p>
          {t(
            "On your local network agentbox uses its own certificate, which the browser does not know. The connection is still encrypted.",
          )}
        </p>
        {guest ? (
          <p>
            {t(
              "This is normal for a box in your own network. Only go on if you got this link from somebody you trust.",
            )}
          </p>
        ) : (
          <>
            <p>
              {tx(
                "To make sure you reached your box and not something else, open the certificate details (the icon left of the address) and compare its {fingerprint} with the one {command} printed in the console. If they differ, stop here.",
                {
                  fingerprint: <strong>{t("SHA-256 fingerprint")}</strong>,
                  command: <Code>sudo agentbox up</Code>,
                },
              )}
            </p>
            <p>
              {tx(
                "Prefer no warning at all? Use the SSH tunnel the console shows and open {address}.",
                { address: <Code>http://localhost:8080/setup/</Code> },
              )}
            </p>
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

const Code = ({ children }: { children: string }) => (
  <code className="font-mono text-xs">{children}</code>
)
