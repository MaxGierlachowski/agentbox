import { createApp } from "./app"
import { loadConfig } from "./config"

const cfg = loadConfig(process.env)
// Hosting panels often store a PEM on one line with literal \n.
const ca = cfg.PROXMOX_CA?.replaceAll("\\n", "\n")
const app = createApp(cfg, (url, init) => fetch(url, { ...init, tls: ca ? { ca } : undefined }))

// Creating a VM takes longer than Bun's default idle timeout of 10 s.
Bun.serve({ port: cfg.PORT, idleTimeout: 120, fetch: app.fetch })
console.log(`box-runner on :${cfg.PORT}, boxes on ${cfg.PROXMOX_NODE}/${cfg.PROXMOX_POOL}`)
