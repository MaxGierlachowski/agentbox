"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "@workspace/ui/components/sonner"
import { useRouter } from "next/navigation"
import { api } from "./api"
import { forgetBanner } from "./banner"
import { errorMessage } from "./errors"

export function useLogout() {
  const router = useRouter()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.logout,
    onSuccess: ({ endSessionUrl }) => {
      forgetBanner()
      queryClient.clear()
      // End the Logto session too; it sends the browser back to /login.
      if (endSessionUrl) window.location.assign(endSessionUrl)
      else router.replace("/login")
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
}
