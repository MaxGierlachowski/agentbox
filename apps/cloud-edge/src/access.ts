import { SESSION_TTL_SECONDS, type Session } from "./session"

export const ACCESS_CHECK_MS = 60_000
/** Every request to a box waits for the answer, so a control plane that hangs counts as down. */
const TIMEOUT_MS = 3_000

/**
 * Asks the control plane, at most once a minute, whether a team member may still open the box. The
 * session cookie outlives their removal. While the control plane does not answer, the last answer
 * counts: the cookie proves that they were allowed. `isNew` asks in any case: a new device stays.
 */
export function accessCheck(
  appUrl: string,
  http = (url: string): Promise<Response> =>
    fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) }),
) {
  const answers = new Map<string, { until: number; allowed: Promise<boolean> }>()
  return ({ boxId, member }: Session, isNew = false): Promise<boolean> => {
    if (!member) return Promise.resolve(true)
    const key = `${boxId} ${member}`
    const last = answers.get(key)
    const now = Date.now()
    if (!isNew && last && last.until > now) return last.allowed
    const query = new URLSearchParams({ box: boxId, user: member })
    const allowed = http(`${appUrl}/api/edge/access?${query}`)
      .then((res) => {
        if (res.ok || res.status === 403) return res.ok
        throw new Error(`access check answered ${res.status}`)
      })
      .catch(() => last?.allowed ?? true)
    // Kept as long as a session can last, so a refusal is not forgotten during an outage.
    for (const [k, { until }] of answers)
      if (until + SESSION_TTL_SECONDS * 1000 <= now) answers.delete(k)
    answers.set(key, { until: now + ACCESS_CHECK_MS, allowed })
    return allowed
  }
}

export type AccessCheck = ReturnType<typeof accessCheck>
