// Two whole boxes on one machine, each installed by the real installer in a container of its own, with an AI
// service that does what it is told and a relay between them. See README.md.
//
//   bun e2e/two-boxes/stand.ts up [--skip-build]   build, install and fill; again after a change: update both
//   bun e2e/two-boxes/stand.ts connect             connect the two
//   bun e2e/two-boxes/stand.ts off|on dev|cfo      switch one off like a machine, and on again
//   bun e2e/two-boxes/stand.ts cut|mend dev|cfo    take its way to the other box and the relay; people still get in
//   bun e2e/two-boxes/stand.ts forget              forget all questions between them (20 a day are allowed)
//   bun e2e/two-boxes/stand.ts status              where to open them, and who can sign in
//   bun e2e/two-boxes/stand.ts down                remove everything but the prepared image
import { createHash } from "node:crypto"
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { $ } from "bun"
import pkg from "../../apps/agentbox/package.json" with { type: "json" }
import pinned from "../../apps/agentbox/src/host/artifacts.json" with { type: "json" }
import {
  BOX_IDS,
  Box,
  type BoxId,
  connectBoxes,
  fillBox,
  PASSWORD,
  type Session,
  TEAMS,
} from "./box"

const ROOT = resolve(import.meta.dir, "../..")
const UI = resolve(process.env.AGENTBOX_UI ?? join(ROOT, "../agentbox-ui"))
const OUT = join(import.meta.dir, ".out")
const REL = join(OUT, "rel")
const ARCH = process.arch === "arm64" ? "arm64" : "x64"

const NET = "two-boxes"
const AI = { ip: "10.77.0.2", port: 9988 }
const RELAY = { ip: "10.77.0.3", port: 3340 }
/** For a box that moves to another relay. */
const RELAY_2 = { ip: "10.77.0.4", port: 3340 }
export const relayOf = ({ ip, port } = RELAY) => `http://${ip}:${port}`
export const otherRelay = relayOf(RELAY_2)
const PLACES: Record<BoxId, { ip: string; port: number }> = {
  dev: { ip: "10.77.0.11", port: 18443 },
  cfo: { ip: "10.77.0.12", port: 28443 },
}
const SURROUNDINGS = ["two-boxes-ai", "two-boxes-relay", "two-boxes-relay-2"]
const containerOf = (id: BoxId) => `two-boxes-${id}`
/** Two VMs instead: their addresses in TWO_BOXES_DEV and TWO_BOXES_CFO. */
export const urlOf = (id: BoxId) =>
  process.env[`TWO_BOXES_${id.toUpperCase()}`] ?? `https://localhost:${PLACES[id].port}`
export const boxOf = (id: BoxId) => new Box(urlOf(id))
const say = (text: string) => console.log(`\x1b[1m== ${text}\x1b[0m`)

/** Runs something as root in a box; throws with what it printed. */
export async function inBox(id: BoxId | string, command: string, env: Record<string, string> = {}) {
  const name = id in PLACES ? containerOf(id as BoxId) : id
  const given = Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`])
  const run = await $`docker exec ${given} ${name} bash -c ${command}`.quiet().nothrow()
  if (run.exitCode !== 0)
    throw new Error(`${name}: ${command}\n${run.stdout}${run.stderr}`.slice(-3000))
  return run.stdout.toString()
}

const exists = async (name: string) =>
  (await $`docker container inspect ${name}`.quiet().nothrow()).exitCode === 0

/** A fresh Ubuntu with systemd. */
async function startMachine(name: string, image: string, args: string[]) {
  const systemd = ["--privileged", "--cgroupns=host", "-v", "/sys/fs/cgroup:/sys/fs/cgroup:rw"]
  const memory = ["--tmpfs", "/run", "--tmpfs", "/run/lock"]
  await $`docker run -d --name ${name} ${systemd} ${memory} ${args} ${image}`.quiet()
  await booted(name)
}

/** Copied, not mounted: the boxes may come from another checkout than the one that updates them. */
async function bringRelease(name: string) {
  await inBox(name, "rm -rf /rel")
  await $`docker cp -q ${REL} ${name}:/rel`.quiet()
}

const booted = (name: string) =>
  inBox(
    name,
    `timeout 90 bash -c 'until systemctl is-system-running | grep -qE "running|degraded"; do sleep 1; done'`,
  )

async function build() {
  say("Build agentbox")
  await $`bun scripts/release.ts --targets linux-${ARCH}`.cwd(ROOT).quiet()
  say("Build agentbox-ui")
  await $`npm run release:tarball`.cwd(UI).quiet()
}

/** What the installer finds under /rel: this agentbox and this agentbox-ui, the rest as pinned. */
async function stage() {
  const from = join(ROOT, "apps/agentbox/dist/release")
  const to = join(REL, `v${pkg.version}`)
  await mkdir(to, { recursive: true })
  for (const file of [`agentbox-linux-${ARCH}`, "install.sh", "SHA256SUMS"])
    await copyFile(join(from, file), join(to, file))
  const { version } = JSON.parse(await readFile(join(UI, "package.json"), "utf8"))
  const tarball = await readFile(join(UI, "dist", `agentbox-ui-${version}.tgz`))
  await writeFile(join(REL, "agentbox-ui.tgz"), tarball)
  const sha256 = createHash("sha256").update(tarball).digest("hex")
  const ui = { version, sha256, url: "file:///rel/agentbox-ui.tgz" }
  const artifacts = pinned.map((a) => (a.name === "hermes-ui" ? { ...a, ...ui } : a))
  await writeFile(join(REL, "artifacts.json"), JSON.stringify(artifacts))
}

const INSTALL = `sh /rel/v${pkg.version}/install.sh`
const INSTALL_ENV = {
  AGENTBOX_BASE_URL: "file:///rel",
  AGENTBOX_ARTIFACTS: "/rel/artifacts.json",
  AGENTBOX_BROWSER_SOURCE: "cft",
  // The relay here has no certificate, and a link for another box names it.
  AGENTBOX_PLAIN_RELAY: "1",
}

/** Everything that is downloaded, once: an image with all components and no box in it yet. */
async function prepareImage() {
  const host = join(ROOT, "packages/providers/src/host")
  const hash = createHash("sha256").update(JSON.stringify(pinned))
  for (const file of ["components.ts", ...(await readdir(join(host, "scripts"))).sort()])
    hash.update(await readFile(join(host, file === "components.ts" ? "" : "scripts", file)))
  const image = `two-boxes:${hash.digest("hex").slice(0, 12)}`
  if ((await $`docker image inspect ${image}`.quiet().nothrow()).exitCode === 0) return image

  say("Prepare the image, once (several minutes)")
  await $`docker build -q -t agentbox-testvm ${join(ROOT, "e2e/video")}`.quiet()
  const name = "two-boxes-image"
  await $`docker rm -f ${name}`.quiet().nothrow()
  // Behind a proxy on this machine, the installer has to go through it, too.
  const { HTTPS_PROXY: proxy, NODE_EXTRA_CA_CERTS: ca } = process.env
  const trust = "/etc/ssl/certs/ca-certificates.crt"
  await startMachine(name, "agentbox-testvm", [
    ...(proxy ? ["--network", "host"] : []),
    ...(proxy && ca ? ["-v", `${ca}:/usr/local/share/ca-certificates/proxy.crt:ro`] : []),
  ])
  const env = proxy && {
    ...{ HTTPS_PROXY: proxy, https_proxy: proxy, NO_PROXY: "localhost,127.0.0.1" },
    ...{ SSL_CERT_FILE: trust, NODE_EXTRA_CA_CERTS: trust, REQUESTS_CA_BUNDLE: trust },
  }
  await inBox(name, "update-ca-certificates")
  // A container has no cloud-init to reset.
  await inBox(name, "ln -s /usr/bin/true /usr/local/bin/cloud-init")
  await bringRelease(name)
  await inBox(name, `${INSTALL} && agentbox prepare-image`, { ...INSTALL_ENV, ...env })
  await inBox(name, "rm /usr/local/bin/cloud-init; rm -r /rel; truncate -s 0 /etc/machine-id")
  await $`docker stop ${name}`.quiet()
  await $`docker commit ${name} ${image}`.quiet()
  await $`docker rm ${name}`.quiet()
  return image
}

async function startSurroundings() {
  await $`docker network create --subnet 10.77.0.0/24 ${NET}`.quiet().nothrow()
  await $`docker rm -f ${SURROUNDINGS}`.quiet().nothrow()
  const { ip, port } = AI
  const files = ["-v", `${import.meta.dir}:/stand:ro`, "-p", `127.0.0.1:${port}:${port}`]
  await $`docker run -d --name two-boxes-ai --network ${NET} --ip ${ip} ${files} oven/bun:1.4.5 bun /stand/ai.ts`.quiet()
  const config = `enable_metrics = false\nhttp_bind_addr = "0.0.0.0:${RELAY.port}"\n`
  await writeFile(join(OUT, "relay.toml"), config)
  const relay = ["-v", `${join(OUT, "relay.toml")}:/relay.toml:ro`]
  for (const [name, { ip }] of [
    ["two-boxes-relay", RELAY],
    ["two-boxes-relay-2", RELAY_2],
  ] as const)
    await $`docker run -d --name ${name} --network ${NET} --ip ${ip} ${relay} n0computer/iroh-relay:v1.5.0 --dev --config-path /relay.toml`.quiet()
}

async function installBox(id: BoxId, image: string) {
  const { ip, port } = PLACES[id]
  const relay = relayOf()
  if (!(await exists(containerOf(id)))) {
    const place = ["--network", NET, "--ip", ip, "-p", `127.0.0.1:${port}:8443`]
    await startMachine(containerOf(id), image, ["--hostname", id, ...place])
    const config = `[iroh]\nrelay_url = "${relay}"\n\n[features]\nboxes = true\n`
    await inBox(
      id,
      `mkdir -p /etc/agentbox/env && printf '%s' '${config}' > /etc/agentbox/config.toml`,
    )
    await inBox(id, `echo IROH_RELAY_URL=${relay} > /etc/agentbox/env/iroh.env`)
    // Ace answers alone from released facts: off by default.
    const units =
      "[Manager]\\nDefaultEnvironment=AGENTBOX_PLAIN_RELAY=1 AGENTBOX_UI_BOXES_SELF=1\\n"
    const dir = "/etc/systemd/system.conf.d"
    await inBox(
      id,
      `mkdir -p ${dir} && printf '${units}' > ${dir}/two-boxes.conf && systemctl daemon-reexec`,
    )
  }
  // agentbox changes the relay as root through sudo, which drops the environment: without this it refuses http.
  const keep = 'Defaults env_keep += "AGENTBOX_PLAIN_RELAY"'
  await inBox(
    id,
    `mkdir -p /etc/sudoers.d && echo '${keep}' > /etc/sudoers.d/two-boxes && chmod 440 /etc/sudoers.d/two-boxes`,
  )
  await bringRelease(containerOf(id))
  await inBox(id, INSTALL, { ...INSTALL_ENV, AGENTBOX_UP: "1", AGENTBOX_LISTEN: "lan" })
  // The version stays the same after a change, so the installer sees no reason to restart it.
  await inBox(id, "systemctl restart agentbox-hermes-ui")
  await useAi(id)
  // Ace reads which tools agentbox-ui has only when he starts.
  await inBox(id, "systemctl restart agentbox-hermes")
  // Without the relay nothing gets from one box to the other.
  await inBox(id, "timeout 60 bash -c 'until curl -sf localhost:8090/healthz; do sleep 1; done'")
  say(`${TEAMS[id].name}: installed`)
}

async function useAi(id: BoxId) {
  const url = `http://${AI.ip}:${AI.port}/${id}/v1`
  const settings = { provider: "custom", base_url: url, default: "fake" }
  const set = Object.entries(settings).map(
    ([key, value]) => `hermes config set model.${key} ${value}`,
  )
  await inBox(
    id,
    `grep -qF ${url} /home/agentbox/.hermes/config.yaml || { runuser -u agentbox -- env HOME=/home/agentbox bash -c '${set.join(" && ")}' ; }`,
  )
}

const OTP = /#otp=([a-z-]+)/
const otpOf = async (id: BoxId) => (await inBox(id, "agentbox otp")).match(OTP)?.[1] ?? ""

export const ownerOf = (id: BoxId) => boxOf(id).signIn(TEAMS[id].people[0].login)

const fill = async (id: BoxId) => setUp(await fillBox(boxOf(id), id, () => otpOf(id)), id)

async function setUp(owner: Session, id: BoxId) {
  await owner.call("onboarding/save", { name: TEAMS[id].people[0].name, introSeen: true })
  await owner.call("onboarding/complete")
  await owner.call("ai/probe")
}

/** Between this box and the others, both ways, also for connections that are open. */
export async function setCut(id: BoxId, isCut: boolean) {
  const others = BOX_IDS.filter((other) => other !== id).map((other) => PLACES[other].ip)
  const rules = [...others, RELAY.ip, RELAY_2.ip].flatMap((ip) => [
    `INPUT -s ${ip}`,
    `OUTPUT -d ${ip}`,
  ])
  for (const rule of rules) {
    await inBox(id, `iptables -D ${rule} -j DROP 2>/dev/null || true`)
    if (isCut) await inBox(id, `iptables -I ${rule} -j DROP`)
  }
}

/** Forgets all questions and released facts, and with them how many were asked today. */
export async function forget(id: BoxId) {
  const file = "/var/lib/agentbox/hermes-ui/boxes.json"
  const empty = "d.questions = {}; d.facts = {}; d.outgoing = []"
  const write = `const d = require("${file}"); ${empty}; require("fs").writeFileSync("${file}", JSON.stringify(d))`
  await inBox(
    id,
    `systemctl stop agentbox-hermes-ui; runuser -u agentbox -- node -e '${write}'; systemctl start agentbox-hermes-ui`,
  )
  await inBox(id, "timeout 30 bash -c 'until curl -s localhost:8787 >/dev/null; do sleep 1; done'")
}

async function status() {
  for (const id of BOX_IDS) {
    const state = await $`docker inspect -f {{.State.Status}} ${containerOf(id)}`.quiet().nothrow()
    const { name, people } = TEAMS[id]
    console.log(
      `\n${name} (${id}): ${state.stdout.toString().trim() || "not there"}  ${urlOf(id)}/hermes/`,
    )
    for (const { login, role } of people) console.log(`  ${role.padEnd(7)} ${login}`)
  }
  console.log(`\nPassword for all: ${PASSWORD}`)
  console.log(`What the AI was asked: http://localhost:${AI.port}/requests`)
}

const boxArg = (value?: string) => {
  if (BOX_IDS.includes(value as BoxId)) return value as BoxId
  throw new Error(`Which box? ${BOX_IDS.join(" or ")}`)
}

/** Off like a machine that is switched off. */
export const turnOff = (id: BoxId) => $`docker stop ${containerOf(id)}`.quiet()

export async function turnOn(id: BoxId) {
  await $`docker start ${containerOf(id)}`.quiet()
  await booted(containerOf(id))
}

const COMMANDS: Record<string, (arg?: string) => Promise<unknown>> = {
  // For two VMs, see vm.sh.
  build: async () => {
    await build()
    await stage()
    await $`tar -cf ${join(OUT, "rel.tar")} -C ${REL} .`
  },
  fill: async (arg) => {
    const id = boxArg(arg)
    const otp = async () => (await $`agentbox otp`.text()).match(OTP)?.[1] ?? ""
    await setUp(await fillBox(boxOf(id), id, otp), id)
  },
  up: async (arg) => {
    if (arg !== "--skip-build") await build()
    await stage()
    const image = await prepareImage()
    await startSurroundings()
    say("Install both boxes")
    await Promise.all(BOX_IDS.map((id) => installBox(id, image)))
    say("Bring in the people")
    await Promise.all(BOX_IDS.map(fill))
    await status()
  },
  connect: async () => connectBoxes(await ownerOf("dev"), await ownerOf("cfo")),
  off: (arg) => turnOff(boxArg(arg)),
  on: (arg) => turnOn(boxArg(arg)),
  forget: () => Promise.all(BOX_IDS.map(forget)),
  cut: (arg) => setCut(boxArg(arg), true),
  mend: (arg) => setCut(boxArg(arg), false),
  status,
  down: async () => {
    const all = [...BOX_IDS.map(containerOf), ...SURROUNDINGS]
    await $`docker rm -f ${all}`.quiet().nothrow()
    await $`docker network rm ${NET}`.quiet().nothrow()
  },
}

if (import.meta.main) {
  const [command = "", arg] = process.argv.slice(2)
  const run = COMMANDS[command]
  if (!run) throw new Error(`Commands: ${Object.keys(COMMANDS).join(", ")}`)
  await run(arg)
}
