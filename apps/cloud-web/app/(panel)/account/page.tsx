"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { KeyValueList } from "@workspace/ui/composites/key-value-list"
import { PageHeader } from "@workspace/ui/composites/page-header"
import { LogOutIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { errorMessage, orpc } from "../../../lib/orpc"

export default function AccountPage() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const me = useQuery(orpc.auth.me.queryOptions())
  const logout = useMutation(
    orpc.auth.logout.mutationOptions({
      onSuccess: () => {
        queryClient.clear()
        router.replace("/sign-in/")
      },
      onError: (err) => toast.error(errorMessage(err)),
    }),
  )

  return (
    <>
      <PageHeader title="Account" />
      <Card>
        <CardHeader>
          <CardTitle>Signed in</CardTitle>
          <CardDescription>Sign-in links go to this address.</CardDescription>
        </CardHeader>
        <CardContent>
          <KeyValueList
            className="[&_dd]:font-sans [&_dd]:text-sm"
            items={[
              { label: "Email", value: me.data?.email },
              ...(me.data?.name ? [{ label: "Name", value: me.data.name }] : []),
            ]}
          />
        </CardContent>
        <CardFooter>
          <Button variant="outline" disabled={logout.isPending} onClick={() => logout.mutate({})}>
            {logout.isPending ? <Spinner /> : <LogOutIcon />}
            Sign out
          </Button>
        </CardFooter>
      </Card>
    </>
  )
}
