"use client"

import { useQuery } from "@tanstack/react-query"
import { configQuery } from "./api"

export const useConfig = () => useQuery(configQuery).data
