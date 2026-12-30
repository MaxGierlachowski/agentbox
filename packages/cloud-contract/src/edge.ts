import { z } from "zod"
import { MemberRole } from "./domain"

/**
 * Between the control plane and the edge (apps/cloud-edge). The panel's "Open" sends the browser to
 * `https://<box host><EDGE_OPEN_PATH>?ticket=<jwt>`; the edge swaps the ticket for its own cookie.
 */
export const EDGE_OPEN_PATH = "/.edge/open"

/** On the edge's own host (`https://<BOX_DOMAIN>`): the identity a box has to trust. */
export const edgeIdentityPath = (boxId: string) => `/boxes/${encodeURIComponent(boxId)}/identity`

const EndpointId = z.string().regex(/^[0-9a-f]{64}$/)

export const EdgeIdentity = z.object({ endpointId: EndpointId })
export type EdgeIdentity = z.infer<typeof EdgeIdentity>

/** JWT `typ` of the ticket, so no other token signed with the same key passes as one. */
export const OPEN_TICKET_TYP = "open-ticket"
export const OPEN_TICKET_TTL_SECONDS = 60

/** Claims of the ticket besides `iss` (control plane), `aud` (box host), `iat` and `exp`. */
export const OpenTicket = z.object({
  jti: z.string().min(1),
  /** Control-plane user id of the owner: the only user a box knows. */
  sub: z.string().min(1),
  /** Who opened the box, when that is a team member: the edge asks whether they still may. */
  member: z.string().min(1).optional(),
  /** Their name, so that the assistant on the box knows whom it answers. */
  memberName: z.string().optional(),
  /** For a box that does not know them yet. Boxes of a team without `member`: the owner asks. */
  memberRole: MemberRole.optional(),
  memberEmail: z.string().optional(),
  boxId: z.string().min(1),
  /** The box's iroh endpoint id. */
  endpointId: EndpointId,
  /** Where to land on the box. */
  path: z.string().startsWith("/"),
})
export type OpenTicket = z.infer<typeof OpenTicket>

/** `GET /api/edge/box?host=`: how the edge reaches a box for somebody without a ticket. */
export const EdgeBox = z.object({ boxId: z.string(), endpointId: EndpointId })
export type EdgeBox = z.infer<typeof EdgeBox>
