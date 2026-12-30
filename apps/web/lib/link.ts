import { useQuery } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"
import { ApiError, api } from "./api"

const subscribe = (notify: () => void) => {
  window.addEventListener("hashchange", notify)
  return () => window.removeEventListener("hashchange", notify)
}

/**
 * The code of a link. It travels in the fragment, so it never reaches a server log, and stays in the
 * address until it is used, so that the page can be loaded again.
 */
export const useLinkCode = (name: "invite" | "code") =>
  useSyncExternalStore(
    subscribe,
    () => new URLSearchParams(location.hash.slice(1)).get(name),
    () => null,
  )

/** What the link is for. Asking does not use it up. */
export const useOffer = (code: string | null) =>
  useQuery({
    queryKey: ["join", code],
    queryFn: () => api.joinLook(code ?? ""),
    enabled: code !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: (count, error) => !(error instanceof ApiError) && count < 2,
  })
