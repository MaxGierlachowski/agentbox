"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { AdminCustomer } from "@workspace/cloud-contract"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card"
import { Field, FieldLabel } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { toast } from "@workspace/ui/components/sonner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table"
import { ConfirmDialog } from "@workspace/ui/composites/confirm-dialog"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { PageHeader } from "@workspace/ui/composites/page-header"
import { useState } from "react"
import { errorMessage, orpc } from "../../../lib/orpc"

const when = (iso: string) => new Date(iso).toLocaleString()

/** Operators only (ADMIN_EMAILS): find a customer, read their boxes, suspend or lift it. */
export default function AdminPage() {
  const me = useQuery(orpc.auth.me.queryOptions())
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState<string | null>(null)
  const customers = useQuery({
    ...orpc.admin.customers.queryOptions({ input: { query } }),
    enabled: me.data?.admin === true,
  })

  if (me.data && !me.data.admin)
    return <ErrorState title="Not available" message="This page is for operators." />

  return (
    <>
      <PageHeader title="Admin" description="Customers, their boxes and suspensions." />
      <Field>
        <FieldLabel htmlFor="admin-search">Email contains</FieldLabel>
        <Input
          id="admin-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="name@example.org"
        />
      </Field>
      {customers.isError ? (
        <ErrorState title="Search failed" message={errorMessage(customers.error)} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Subscription</TableHead>
              <TableHead>Boxes</TableHead>
              <TableHead>Since</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {customers.data?.map((c) => (
              <TableRow
                key={c.userId}
                data-state={selected === c.userId ? "selected" : undefined}
                className="cursor-pointer"
                onClick={() => setSelected(c.userId)}
              >
                <TableCell>
                  {c.email} {c.suspended ? <Badge variant="destructive">suspended</Badge> : null}
                </TableCell>
                <TableCell>{c.subscription ?? "none"}</TableCell>
                <TableCell>{c.boxes}</TableCell>
                <TableCell>{when(c.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {selected ? <CustomerDetail userId={selected} /> : null}
    </>
  )
}

function CustomerDetail({ userId }: { userId: string }) {
  const queryClient = useQueryClient()
  const detail = useQuery(orpc.admin.customer.queryOptions({ input: { userId } }))
  const [reason, setReason] = useState("")
  const [confirming, setConfirming] = useState(false)
  const suspend = useMutation(
    orpc.admin.suspend.mutationOptions({
      onSuccess: (c: AdminCustomer) => {
        toast.success(c.suspended ? "Suspended" : "Suspension lifted")
        setReason("")
        void queryClient.invalidateQueries({ queryKey: orpc.admin.key() })
      },
      onError: (err) => toast.error(errorMessage(err)),
    }),
  )

  if (detail.isError)
    return <ErrorState title="Customer not found" message={errorMessage(detail.error)} />
  if (!detail.data) return null
  const { customer, boxes, events } = detail.data
  const action = customer.suspended ? "Lift suspension" : "Suspend"

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {customer.email}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          {boxes.length ? null : <p className="text-muted-foreground text-sm">No boxes.</p>}
          {boxes.map((b) => (
            <p key={b.id} className="text-sm">
              <span className="font-medium">{b.name}</span> · {b.state} (wants {b.desiredState}) ·{" "}
              {b.location} · {b.agentboxVersion ?? "no report yet"}
            </p>
          ))}
        </div>
        <div className="flex items-end gap-2">
          <Field className="flex-1">
            <FieldLabel htmlFor="admin-reason">Reason (logged)</FieldLabel>
            <Input id="admin-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button
            variant={customer.suspended ? "outline" : "destructive"}
            disabled={reason.trim().length < 3 || suspend.isPending}
            onClick={() => setConfirming(true)}
          >
            {action}
          </Button>
        </div>
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={`${action} ${customer.email}?`}
          description={
            customer.suspended
              ? "The customer can start their boxes again."
              : "Their boxes stop, nothing starts and no new trial is granted. Disks stay."
          }
          confirmLabel={action}
          onConfirm={() =>
            suspend.mutate({ userId, suspended: !customer.suspended, reason: reason.trim() })
          }
        />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Event</TableHead>
              <TableHead>Message</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((e) => (
              <TableRow key={`${e.boxId}-${e.at}-${e.kind}`}>
                <TableCell>{when(e.at)}</TableCell>
                <TableCell>
                  {e.kind}
                  {e.toState ? ` → ${e.toState}` : ""}
                </TableCell>
                <TableCell className="text-muted-foreground">{e.message}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}
