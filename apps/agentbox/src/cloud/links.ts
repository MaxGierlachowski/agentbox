import type { CloudLinks } from "@workspace/contract"
import type { CloudConfig } from "./config"

/** Where the owner of a hosted box finds its server, subscription and invoices. */
export function cloudLinks({
  controlPlane,
  boxId,
}: Pick<CloudConfig, "controlPlane" | "boxId">): CloudLinks {
  const link = (to: string) => `${controlPlane}/from-box?${new URLSearchParams({ box: boxId, to })}`
  return {
    dashboard: link("boxes"),
    access: link("access"),
    billing: link("billing"),
    account: link("account"),
    newBox: link("new"),
  }
}
