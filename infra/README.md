# infra

OpenTofu for the hosted offer (ADR 0014, 0015). The box itself needs none of this: self-hosters
run `install.sh` on their own VM.

```
bootstrap/        once per AWS account: state bucket, GitHub OIDC deploy role (local state)
modules/
  network/        VPC, 2 public subnets (ALB, Fargate), 2 private subnets (RDS), no NAT
  database/       RDS PostgreSQL 17, password managed by RDS in Secrets Manager
  control-plane/  ECR, ECS Fargate (api, worker, edge), ALB, SSM secrets, IAM, logs
  dns/            Route 53 zone, ACM for app.<domain> and *.box.<domain>, SES with DKIM
  site/           landing and docs: S3 + CloudFront at <domain> and www
  hetzner/        shared settings for box VMs: the firewall (no inbound, no SMTP out)
  stack/          one environment wired together (+ tests/ against mocked providers)
envs/staging, envs/prod   backend, providers, inputs
check.sh          fmt, validate, mocked plan test (CI and `bun run verify`)
```

Box VMs are **not** in OpenTofu state. The control plane's worker creates and deletes them through
the Hetzner API and labels them `agentbox-role=box`, which attaches the shared firewall.

## First time

1. AWS account, then `cd infra/bootstrap && tofu init && tofu apply -var github_repo=<owner>/<repo>`.
   Note `state_bucket` and `deploy_role_arn`.
2. One Hetzner Cloud project per environment, an API token for each (`HCLOUD_TOKEN`).
3. `cd infra/envs/staging && tofu init -backend-config="bucket=<state_bucket>"`, then
   `tofu apply -var domain=staging.<your-domain>`. Set the `name_servers` output as NS records for that
   name at the registrar or in the parent zone. ACM validation waits for DNS.
4. Put the real secrets into SSM (OpenTofu only creates placeholders and never reads them back):
   `aws ssm put-parameter --overwrite --type SecureString --name /agentbox/staging/<name> --value …`
   for `session-secret`, `stripe-secret-key`, `stripe-webhook-secret`, `hcloud-token`,
   `claim-signing-key`, `edge-signing-key`, `box-callback-secret`, `edge-iroh-key`,
   `github-client-secret`. Fresh keys come from the cloud binary (see `apps/cloud/README.md`).
   Plain inputs go to `tofu apply`: `-var github_client_id=…`, `-var edge_endpoint_id=…` (the public
   half of `edge-iroh-key`) and `-var alarm_email=…` (confirm the SNS mail once) and `-var stripe_price_standard=price_…`.
   In Stripe: webhook endpoint `https://app.<domain>/api/stripe/webhook` (events listed in
   `apps/cloud/README.md`), Customer Portal on, trial end without a card cancels. GitHub OAuth app
   callback: `https://app.<domain>/api/auth/github/callback`. SES must be out of the sandbox.
5. Push the first `apps/cloud` image to the ECR repository, then apply again with
   `-var image_tag=<tag> -var 'desired_count={api=1,worker=1,edge=1}'`.

## Deploys from GitHub

After the first apply, `.github/workflows/cloud-deploy.yml` takes over: every push to `main` that
touches the cloud builds the arm64 image, pushes it to ECR and applies staging with that tag; prod
runs only by hand (`workflow_dispatch`, environment `prod`, which should require a reviewer).
`.github/workflows/box-image.yml` bakes the Hetzner snapshot for each published release.

Both stay off until the repository variable `CLOUD_DEPLOY_ENABLED` is `true`. Per GitHub
environment (`staging`, `prod`): variables `AWS_DEPLOY_ROLE_ARN` (`deploy_role_arn` from bootstrap),
`TF_STATE_BUCKET`, `DOMAIN`, and the plain inputs from step 4 (`GITHUB_CLIENT_ID`,
`EDGE_ENDPOINT_ID`, `STRIPE_PRICE_STANDARD`, `ALARM_EMAIL`) and `ADMIN_EMAILS` (operators, comma separated); secret `HCLOUD_TOKEN`. Once a snapshot
for a release exists, set `AGENTBOX_RELEASE` to that version and new boxes boot from it.

## Checks without an account

```sh
infra/check.sh      # tofu fmt -check, validate every root, tofu test (mocked AWS and Hetzner)
```

## Cost (rough, per environment, before traffic)

ALB about 20 USD, three small Fargate tasks about 30 USD (ARM64), RDS db.t4g.micro about 15 USD
(prod: db.t4g.small), public IPv4 about 11 USD, Route 53, CloudFront, SES and logs a few USD.
Staging can run with `desired_count` 0 and a stopped database.
