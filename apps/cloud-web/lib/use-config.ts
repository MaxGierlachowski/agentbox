"use client"

import { useQuery } from "@tanstack/react-query"
import { configQuery } from "./api"

export const useConfig = () => useQuery(configQuery).data

/** The new panel, order and introduction (Worker variable `JOURNEY`); false until it is known. */
export const useJourney = () => useConfig()?.journey ?? false
