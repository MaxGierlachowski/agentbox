"use client"

import { useQuery } from "@tanstack/react-query"
import type { Me } from "@workspace/cloud-contract"
import { useRouter } from "next/navigation"
import { useEffect } from "react"
import { loginHere } from "./auth"
import { isUnauthorized } from "./errors"
import { orpc, setShownTeam } from "./orpc"

/** Where `me.next` sends a signed-in user (cloud-saas.md §5.7). */
export function nextPath(me: Pick<Me, "next" | "boxId">) {
  switch (me.next) {
    case "new-box":
      return "/new"
    case "checkout":
      return me.boxId ? `/new?box=${encodeURIComponent(me.boxId)}` : "/new"
    case "provisioning":
      return me.boxId ? `/boxes/provisioning?id=${encodeURIComponent(me.boxId)}` : "/boxes"
    case "team":
      return "/team"
    case "verify-email":
      return "/account"
    default:
      return "/boxes"
  }
}

/** Ordering, deleting, billing and people: everybody in the team but plain members. */
export const canManage = (me: Pick<Me, "team"> | undefined) => me?.team.role !== "member"

/** The signed-in user; sends signed-out visitors to /login. */
export function useMe() {
  const router = useRouter()
  const me = useQuery(orpc.me.queryOptions())
  const signedOut = me.isError && isUnauthorized(me.error)
  useEffect(() => {
    if (signedOut) router.replace(loginHere())
  }, [signedOut, router])
  const team = me.data?.team.id
  useEffect(() => {
    if (team) setShownTeam(team)
  }, [team])
  return me
}
