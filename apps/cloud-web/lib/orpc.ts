import { createORPCClient } from "@orpc/client"
import { RPCLink } from "@orpc/client/fetch"
import type { ContractRouterClient } from "@orpc/contract"
import { createTanstackQueryUtils } from "@orpc/tanstack-query"
import type { CloudContract } from "@workspace/cloud-contract"
import { TEAM_HEADER } from "@workspace/cloud-contract/constants"

let team: string | undefined

/** The team this tab shows. The server refuses orders when another tab switched meanwhile. */
export const setShownTeam = (id: string) => {
  team = id
}

const link = new RPCLink({
  url: () => `${window.location.origin}/api/rpc`,
  headers: () => (team ? { [TEAM_HEADER]: team } : {}),
})

export const client: ContractRouterClient<CloudContract> = createORPCClient(link)

export const orpc = createTanstackQueryUtils(client)
