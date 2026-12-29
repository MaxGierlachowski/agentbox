import { z } from "zod"

const Env = z.object({
  PORT: z.coerce.number().default(8790),
  /** Where boxes fetch their cloud-init seed: the public https origin of this service. */
  PUBLIC_URL: z.url(),
  /** The control plane sends this as its PROXMOX_TOKEN. */
  RUNNER_TOKEN: z.string().min(32),
  PROXMOX_URL: z.url(),
  /** `user@realm!name=secret` */
  PROXMOX_TOKEN: z.string().regex(/^[^!\s]+![^=\s]+=\S+$/, "must be user@realm!name=secret"),
  /** PEM of the Proxmox CA (/etc/pve/pve-root-ca.pem); Proxmox is self-signed by default. */
  PROXMOX_CA: z.string().optional(),
  PROXMOX_NODE: z.string().default("proxmox"),
  PROXMOX_POOL: z.string().default("agentbox-staging"),
  PROXMOX_TEMPLATE_ID: z.coerce.number().default(9000),
  /** Boxes get the first free VM id from here on. */
  FIRST_VM_ID: z.coerce.number().default(9001),
  /** The host is small (boxes shrink to half their memory when it is full): refuse more than this. */
  MAX_BOXES: z.coerce.number().default(2),
  /** Optional public key for `ssh ubuntu@<box>`. */
  SSH_PUBLIC_KEY: z
    .string()
    .regex(/^(ssh|ecdsa)-[A-Za-z0-9@.+/= _-]+$/)
    .optional(),
})

export type Config = z.infer<typeof Env>

/** Empty strings count as unset, so a blank line in a hosting panel is harmless. */
export const loadConfig = (env: Record<string, string | undefined>) =>
  Env.parse(Object.fromEntries(Object.entries(env).filter(([, value]) => value?.trim())))
