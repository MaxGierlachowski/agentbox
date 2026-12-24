"use client"

import { Alert, AlertDescription } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Spinner } from "@workspace/ui/components/spinner"
import { CircleXIcon, ExternalLinkIcon } from "lucide-react"
import { type FormEvent, useState } from "react"
import { errorMessage } from "@/lib/errors"
import type { ClaudeSignIn } from "@/lib/use-claude-sign-in"

/** The second half of a Claude sign in: the page is open in another tab, its code goes here. */
export function ClaudePasteForm({ id, signIn }: { id: string; signIn: ClaudeSignIn }) {
  const [code, setCode] = useState("")
  const ready = code.trim().length >= 4 && Boolean(signIn.url)

  if (signIn.problem)
    return (
      <div className="space-y-3 rounded-lg border bg-muted/30 p-3 sm:p-4">
        <Alert variant="destructive">
          <CircleXIcon />
          <AlertDescription>{signIn.problem}</AlertDescription>
        </Alert>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => {
              setCode("")
              signIn.begin()
            }}
          >
            Get a new link
            <ExternalLinkIcon />
          </Button>
          <Button variant="ghost" onClick={signIn.cancel}>
            Cancel
          </Button>
        </div>
      </div>
    )

  return (
    <form
      className="space-y-3 rounded-lg border bg-muted/30 p-3 text-sm sm:p-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        if (ready) signIn.submit(code)
      }}
    >
      {!signIn.url ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Spinner className="size-4" /> Preparing the sign in page…
        </p>
      ) : signIn.blocked ? (
        <div className="space-y-2">
          <p>Your browser did not open the sign in page.</p>
          <Button asChild>
            <a href={signIn.url} target="_blank" rel="noopener noreferrer">
              Open the sign in page
              <ExternalLinkIcon />
            </a>
          </Button>
        </div>
      ) : (
        <p>
          Sign in on the Claude page in the other tab.{" "}
          <a
            href={signIn.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
          >
            Open it again
          </a>
        </p>
      )}
      <div className="space-y-1.5">
        <label htmlFor={id} className="block font-medium">
          Paste the code Claude shows you
        </label>
        <div className="flex flex-wrap gap-2">
          <Input
            id={id}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            className="min-w-48 flex-1 font-mono"
            disabled={signIn.checking}
          />
          <Button type="submit" disabled={!ready || signIn.checking}>
            {signIn.checking ? <Spinner /> : null}
            {signIn.checking ? "Checking…" : "Finish sign in"}
          </Button>
          <Button type="button" variant="ghost" onClick={signIn.cancel}>
            Cancel
          </Button>
        </div>
      </div>
      {signIn.finishError ? (
        <p className="text-destructive" role="alert">
          {errorMessage(signIn.finishError)}
        </p>
      ) : null}
    </form>
  )
}
