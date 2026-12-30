import type { Via } from "../auth/auth"

/** What the first middleware of the server finds out about each request. */
export type Env = {
  Variables: {
    via: Via
    /** It came over the domain for signing in from outside, where nearly everything is closed. */
    door: boolean
  }
}
