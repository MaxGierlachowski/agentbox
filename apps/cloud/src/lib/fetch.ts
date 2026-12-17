/** Outbound HTTP, injectable for tests. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
