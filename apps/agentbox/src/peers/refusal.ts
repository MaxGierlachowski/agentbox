import { BOX_REFUSALS, type BoxRefusal } from "@workspace/contract"

/** Why connecting does not work, in words for people. */
export class BoxRefused extends Error {
  constructor(readonly reason: BoxRefusal) {
    super(BOX_REFUSALS[reason])
  }
}

export const isBoxRefusal = (reason: unknown): reason is BoxRefusal =>
  typeof reason === "string" && Object.hasOwn(BOX_REFUSALS, reason)
