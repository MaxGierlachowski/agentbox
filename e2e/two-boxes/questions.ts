import type { Session } from "./box"

export interface Question {
  id: string
  text: string
  state: string
  delivery?: string
  messages: { type: string; text?: string; from: { kind: "ace" | "person" } }[]
  draft?: { state: "working" | "ready" | "none"; text: string }
}

/** The routes of agentbox-ui for connected boxes. */
export async function api<T>(session: Session, path: string, body?: object): Promise<T> {
  const init = body && { method: "POST", body: JSON.stringify(body) }
  const res = await session.fetch(`/hermes/api/boxes${path}`, init)
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return res.json()
}

/** The id of the connection, each box has its own. */
export const otherBox = async (session: Session) => {
  const { boxes } = await api<{ boxes: { id: string; state: string }[] }>(session, "")
  return boxes.find((box) => box.state === "active")?.id ?? ""
}
