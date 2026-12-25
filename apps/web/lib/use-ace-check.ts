"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { errorMessage } from "./errors"
import { orpc } from "./orpc"

/**
 * Makes sure the chosen model really answers. A model that has not been tested yet is tested
 * right away, also after a reload; the box joins callers that ask during a test.
 */
export function useAceCheck() {
  const queryClient = useQueryClient()
  const ace = useQuery(orpc.ai.status.queryOptions()).data?.hermes
  const probe = useMutation(
    orpc.ai.probe.mutationOptions({
      onSettled: () => queryClient.invalidateQueries({ queryKey: orpc.ai.key() }),
    }),
  )
  const { mutate, reset, isIdle } = probe
  const chosen = Boolean(ace && ace.source !== "none")
  const untested = chosen && !ace?.ready && isIdle
  useEffect(() => {
    if (untested) mutate({})
  }, [untested, mutate])

  return {
    checking: probe.isPending || untested,
    /** The model answered while this screen was open. */
    passed: probe.data?.ok === true,
    problem: !chosen
      ? null
      : probe.error
        ? errorMessage(probe.error)
        : probe.data
          ? probe.data.message
          : null,
    run: () => mutate({}),
    /** Forget the last result: another key or model was chosen. */
    reset,
  }
}
