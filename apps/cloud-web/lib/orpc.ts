import { createORPCClient } from "@orpc/client"
import { RPCLink } from "@orpc/client/fetch"
import type { ContractRouterClient } from "@orpc/contract"
import { createTanstackQueryUtils } from "@orpc/tanstack-query"
import type { Contract } from "@workspace/cloud-contract"

const link = new RPCLink({ url: () => `${window.location.origin}/api/rpc` })

export const client: ContractRouterClient<Contract> = createORPCClient(link)

export const orpc = createTanstackQueryUtils(client)

export const isUnauthorized = (error: unknown) =>
  typeof error === "object" && error !== null && "status" in error && error.status === 401

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong"

/** Leaves the panel: Stripe, GitHub, a box behind the edge, or a plain API route. */
export function go(url: string) {
  window.location.assign(url)
}
