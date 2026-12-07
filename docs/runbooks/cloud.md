# Runbooks: hosted agentbox

What to do when an alarm mails you, and the few manual operations. Environment `<env>` is
`staging` or `prod`; logs live in CloudWatch under `/agentbox/<env>/<role>` (30 days) as JSON
lines. Logs Insights is the fastest way in:

```
fields @timestamp, event, box_id, customer_id, error
| filter level = "error" or event = "box.failed"
| sort @timestamp desc
```

## Alarms

| Alarm | Means | First look |
|---|---|---|
| `agentbox-<env>-box-failed` | a box went to `failed` (a job that kept failing, a vanished server, a box that did not report within 30 minutes of its first boot) | the worker log for that `box_id`; the admin view shows its timeline |
| `agentbox-<env>-trial-auto-stopped` | a trial box ran its CPU or egress above the trial limits for an hour and was stopped | the admin view's timeline (`trial_auto_stopped` with the numbers); see Abuse |
| `agentbox-<env>-<role>-errors` | more than 5 error lines in 5 minutes | the role's log; `config.missing` after a deploy means an SSM value is still `unset` |
| `agentbox-<env>-<role>-unhealthy` | the load balancer has no healthy target for 3 minutes | ECS service events; a task that exits at start logs why before it dies |
| `agentbox-<env>-<role>-5xx` | more than 10 server errors in 5 minutes | the role's log at the same minutes |

## A box failed

1. Admin view (`app.<domain>`, signed in with an address in `ADMIN_EMAILS`): find the customer,
   read the box timeline. `lastError` is what the customer sees.
   A failed box retries from scratch on its own (new server) three times; after that it stays
   failed until the customer deletes it.
2. Hetzner said no (`resource_unavailable`, `placement_error`, limits): the worker already tried the
   other server types in `HCLOUD_DEFAULT_SIZES`. Raise the project limit or add a type.
3. The box did not report back after its first boot: before the retry removes the server, its
   console output in the Hetzner console shows cloud-init and `agentbox up`. A broken release shows up on every new box: set `AGENTBOX_RELEASE` back to the previous
   version (GitHub environment variable, then rerun "Cloud deploy").
4. Many boxes at once: check the Hetzner status page and the worker's `job.failed` lines before
   touching anything; the jobs retry on their own.

## A role does not start

`config.missing` lists the names. Put the value into SSM
(`aws ssm put-parameter --overwrite --type SecureString --name /agentbox/<env>/<name> --value …`)
and force a new deployment: `aws ecs update-service --cluster agentbox-<env> --service <role>
--force-new-deployment`. A bad image: rerun "Cloud deploy" from the last good commit
(`workflow_dispatch` on that ref).

## Stripe

- Webhooks failing (Stripe dashboard shows retries): the api log has `billing.webhook_rejected` lines. A
  wrong `stripe-webhook-secret` answers 400 for every event; fix the SSM value and redeploy the api.
  Stripe retries for 3 days, and handling is idempotent (`stripe_events`).
- A customer paid but boxes stay stopped: the admin view shows the subscription status the control
  plane believes. If it lags behind Stripe, resend the latest `customer.subscription.updated` event
  from the Stripe dashboard.

## Abuse

A trial box above `TRIAL_CPU_LIMIT` or `TRIAL_EGRESS_LIMIT_MBPS` for an hour is stopped every
time the guard sees it (each 15 minutes). Mining or scanning looks like that; a big build may too.
If it repeats, look at the customer and decide.

Suspend the customer in the admin view with a reason (it lands in the api log as
`admin.suspended` with your user id). Their boxes stop, nothing starts and no new trial is granted;
the disks stay. Billing is separate: cancel or refund in Stripe. Lifting the suspension leaves the
boxes stopped; the customer starts them. A box that must go now: cancel the subscription in
Stripe and ask the customer, or delete the server in the Hetzner console (the janitor marks the
box failed). Nobody opens a customer's box.

## Database

RDS keeps 7 days of automated backups. Restore to a new instance from the console (point in time),
point `DATABASE_HOST` of a staging stack at it to look, never write into prod from there.
Every role applies pending migrations when it connects; a task whose migration fails exits, and
ECS keeps the previous tasks serving.

## Keys

`cloud keys` prints fresh key pairs. Rotating `claim-signing-key` or `edge-signing-key` needs the
boxes to learn the new public key (`cloud.toml`); until a rotation path exists (cloud.md §9), keep
these keys and rotate only on compromise, then reprovision affected boxes.
