"use client"

import { useQuery } from "@tanstack/react-query"
import { AceSphere } from "@workspace/ui/composites/stage/ace-sphere"
import { HermesOrb } from "@workspace/ui/composites/stage/hermes-orb"
import { configQuery } from "@/lib/api"

/** Someone waits: the sphere in the new journey, the orb before it. Hidden until it is known which. */
export function AceWaiting({ size }: { size?: number }) {
  const { data, isPending } = useQuery(configQuery)
  if (data?.journey) return <AceSphere size={size} waiting />
  return <HermesOrb state="thinking" className={isPending ? "invisible" : undefined} />
}
