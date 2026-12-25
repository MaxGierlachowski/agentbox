"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { LoginFlow } from "@workspace/contract"
import { useEffect, useRef, useState } from "react"
import { orpc } from "./orpc"
import { useLoginFlow } from "./use-login-flow"

/** The box answered that it does not know the flow (expired or restarted), unlike a lost connection. */
const isGone = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "status" in error &&
  (error.status === 400 || error.status === 404)

/** Opens an empty tab. It has to happen inside the click, before the sign in link is known. */
function openTab() {
  const tab = window.open("", "_blank")
  if (!tab) return null
  tab.opener = null
  tab.document.title = "Claude"
  tab.document.body.textContent = "Opening the Claude sign in page…"
  return tab
}

/**
 * Claude's sign in with a pasted code: `begin` opens the provider page in a new tab, the user
 * pastes the code back, `onDone` runs once the box confirms. The flow id is kept for this browser
 * tab, so a reload (phones drop background tabs) comes back to the same sign in.
 */
export function useClaudeSignIn<T>(
  id: "ace" | "coding",
  start: (input: T | undefined) => Promise<LoginFlow>,
  onDone: () => void,
) {
  const storageKey = `agentbox.sign-in.${id}`
  const queryClient = useQueryClient()
  const [flowId, setFlowId] = useState(() =>
    typeof window === "undefined" ? null : sessionStorage.getItem(storageKey),
  )
  const [blocked, setBlocked] = useState(false)
  const tab = useRef<Window | null>(null)
  const input = useRef<T | undefined>(undefined)

  const remember = (next: string | null) => {
    if (next) sessionStorage.setItem(storageKey, next)
    else sessionStorage.removeItem(storageKey)
    setFlowId(next)
  }
  const store = (flow: LoginFlow) =>
    queryClient.setQueryData(orpc.flows.get.queryKey({ input: { flowId: flow.flowId } }), flow)

  const starting = useMutation({
    mutationFn: start,
    onSuccess: (flow) => {
      store(flow)
      remember(flow.flowId)
    },
    onError: () => {
      tab.current?.close()
      tab.current = null
    },
  })
  const finish = useMutation(orpc.ai.accountLoginFinish.mutationOptions({ onSuccess: store }))
  const stop = useMutation(orpc.flows.cancel.mutationOptions())

  const query = useLoginFlow(flowId)
  const flow = flowId ? query.data : undefined
  const { url, state } = flow ?? {}

  useEffect(() => {
    if (!tab.current) return
    if (url) tab.current.location.href = url
    else if (state === "error") tab.current.close()
    else return
    tab.current = null
  }, [url, state])

  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })
  useEffect(() => {
    if (state !== "done") return
    sessionStorage.removeItem(storageKey)
    done.current()
  }, [state, storageKey])

  const begin = (next?: T) => {
    input.current = next ?? input.current
    if (flowId && state !== "done") stop.mutate({ flowId })
    remember(null)
    finish.reset()
    tab.current = openTab()
    setBlocked(!tab.current)
    starting.mutate(input.current)
  }

  const expired = Boolean(flowId) && query.isError && isGone(query.error)
  return {
    /** Between the click on "Sign in" and the end of the sign in. */
    active: (flowId !== null && state !== "done") || starting.isPending,
    starting: starting.isPending,
    startError: starting.error,
    url,
    /** The browser did not let us open the page: show the link as the main button. */
    blocked,
    /** The sign in is over and needs a new link. */
    problem: expired
      ? "This code has expired. Get a new one."
      : state === "error" || state === "cancelled"
        ? (flow?.message ?? "The sign in stopped before it finished.")
        : null,
    checking: finish.isPending || (state === "starting" && Boolean(url)),
    finishError: finish.error,
    begin,
    submit: (code: string) => {
      if (flowId) finish.mutate({ flowId, code: code.trim() })
    },
    cancel: () => {
      if (flowId) stop.mutate({ flowId })
      remember(null)
      finish.reset()
    },
  }
}

/** What the paste form needs; `begin()` without an account starts the same one again. */
export type ClaudeSignIn = Omit<ReturnType<typeof useClaudeSignIn>, "begin"> & {
  begin: () => void
}
