import { ORPCError } from "@orpc/client"

export const errorMessage = (error: unknown, fallback = "Something went wrong. Try again.") =>
  error instanceof Error && error.message ? error.message : fallback

export const isUnauthorized = (error: unknown) =>
  error instanceof ORPCError && (error.status === 401 || error.code === "UNAUTHORIZED")
