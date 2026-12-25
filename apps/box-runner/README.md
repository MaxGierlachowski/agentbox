# @workspace/box-runner

Runs Agentbox Cloud boxes on a Proxmox host instead of Hetzner, for staging. It answers the part of
the Hetzner Cloud API that `apps/cloud` uses (`/v1/servers`), so the control plane runs its real
Hetzner client and only `HCLOUD_API_URL` differs.

```
Worker (staging) ──HTTPS──► box-runner (Dokploy) ──LAN──► Proxmox API ──► box VM
                                  ▲ cloud-init seed, once ◄───────────────┘
```

- A box is a linked clone of an Ubuntu 24.04 cloud image template. Proxmox cannot take user data over
  its API, so the VM's SMBIOS serial names a one-time seed URL on this service (cloud-init NoCloud).
  Seeds stay in memory for 30 minutes; after a restart in that window, retry the box in the panel.
- Only VMs in `PROXMOX_POOL` that carry the box labels in their description are ever touched.
- `cx33` becomes 4 cores and 6 GB, `cx23` 2 cores and 4 GB; at most `MAX_BOXES` boxes.
- `GET /v1/capacity` (`{ free, available }`, not part of Hetzner's API) says how many more boxes fit. The
  control plane asks before it opens a checkout, so deploy the runner before a control plane that asks.
- Shutdown answers before the guest is off; the control plane polls the status.

## Prepared image

With a plain template every box installs everything itself. A prepared image already has it, so a new
box only configures and starts. For every agentbox release:

1. Clone template 9000 (into the pool, exactly 40 GB of disk, boxes cannot get less than their image) and point its serial number at the seed
   in `image/`: `ds=nocloud;s=https://raw.githubusercontent.com/MaxGierlachowski/agentbox/main/apps/box-runner/image/`
2. Start it. It installs the latest release, runs `agentbox prepare-image` and powers itself off. If it
   stays on, something failed: read `/var/log/cloud-init-output.log`.
3. Convert it to a template and set its id as `BOX_IMAGE` of the control plane.

A box from an older image still gets the latest release: the installer replaces what changed. At Hetzner
the same works with a server and a snapshot, `BOX_IMAGE` is then the snapshot id.

Environment: `src/config.ts`. Required: `PUBLIC_URL`, `RUNNER_TOKEN` (the Worker's `HCLOUD_TOKEN`),
`PROXMOX_URL`, `PROXMOX_TOKEN`, and `PROXMOX_CA` while Proxmox uses its own certificate.

## Proxmox setup (once, as root on the host)

The token may only manage VMs in its pool and use the template, the disk storage and the bridge.

```sh
pveum pool add agentbox-staging
pveum pool modify agentbox-staging --vms 9000 --storage VM-Disks
pveum role add AgentboxRunner --privs "VM.Allocate VM.Clone VM.Audit VM.PowerMgmt VM.Config.CPU VM.Config.Memory VM.Config.Disk VM.Config.HWType VM.Config.Options VM.Config.Network Datastore.AllocateSpace Datastore.Audit SDN.Use Pool.Audit"
pveum user add agentbox@pve
pveum acl modify /pool/agentbox-staging --users agentbox@pve --roles AgentboxRunner
pveum acl modify /sdn/zones/localnetwork --users agentbox@pve --roles AgentboxRunner
pveum user token add agentbox@pve runner --privsep 0
```
