// One reconcile step for one box: compare desired and observed state, take the next step, and say
// when to look again (milliseconds) or nothing when the box is settled. Every step is idempotent:
// a crash at any point is repaired by running the step again.

import { boxes } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import type { Deps } from "../deps"
import { BOX_ID_LABEL } from "../provider/provider"
import { pickImage, userDataFor } from "./provision"
import { type BoxRow, failBox, loadBox, MAX_RETRIES, transition } from "./state"

export const BOOT_TIMEOUT_MS = 10 * 60_000
/** First boot from the plain image runs the installer, so this is generous. */
export const CONVERGE_TIMEOUT_MS = 30 * 60_000
const POLL_MS = 5_000
const CONVERGE_POLL_MS = 30_000

export async function reconcileBox(d: Deps, boxId: string): Promise<number | undefined> {
  const box = await loadBox(d.db, boxId)
  if (!box || box.state === "deleted") return
  if (box.desiredState === "deleted") return destroy(d, box)

  switch (box.state) {
    case "requested":
      await transition(d.db, d, box, "provisioning")
      return 0
    case "provisioning":
      return createServer(d, box)
    case "booting":
      return watchBoot(d, box)
    case "converging":
      if (age(d, box) > CONVERGE_TIMEOUT_MS) {
        await failBox(d, box.id, "the box did not report back after its first boot")
        return
      }
      return CONVERGE_POLL_MS
    case "ready":
      return box.desiredState === "stopped" ? power(d, box, "off") : undefined
    case "stopped":
      return box.desiredState === "running" ? power(d, box, "on") : undefined
    case "failed":
      return recover(d, box)
    case "destroying":
      return destroy(d, box)
  }
}

const age = (d: Deps, box: BoxRow) => d.clock.now().getTime() - box.stateChangedAt.getTime()

async function createServer(d: Deps, box: BoxRow) {
  // A server created by an earlier attempt that crashed before saving its id is adopted.
  let [server] = await d.provider.list({ [BOX_ID_LABEL]: box.id })
  let image = box.image
  if (!server) {
    const picked = await pickImage(d, box.location)
    image = picked.image
    server = await d.provider.create({
      name: `box-${box.slug}`,
      serverTypes: d.config.hcloud.serverTypes,
      location: box.location,
      image: picked.image,
      labels: { ...d.config.hcloud.labels, [BOX_ID_LABEL]: box.id },
      userData: await userDataFor(d, box, picked.installUrl),
    })
    d.log.info("box.server_created", { box_id: box.id, server_id: server.id, image })
  }
  await transition(d.db, d, box, "booting", { set: { serverId: server.id, image } })
  return POLL_MS
}

async function watchBoot(d: Deps, box: BoxRow) {
  const server = box.serverId ? await d.provider.get(box.serverId) : null
  if (!server) {
    await failBox(d, box.id, "the server disappeared while booting")
    return
  }
  if (server.status === "running") {
    await transition(d.db, d, box, "converging")
    return CONVERGE_POLL_MS
  }
  if (age(d, box) > BOOT_TIMEOUT_MS) {
    await failBox(d, box.id, "the server did not boot within 10 minutes")
    return
  }
  return POLL_MS
}

/** ready → stopped and back, following what the provider reports. */
async function power(d: Deps, box: BoxRow, want: "on" | "off") {
  const server = box.serverId ? await d.provider.get(box.serverId) : null
  if (!server) {
    await failBox(d, box.id, "the server disappeared")
    return
  }
  if (want === "off") {
    if (server.status === "off") return void (await transition(d.db, d, box, "stopped"))
    if (server.status === "running") await d.provider.powerOff(server.id)
  } else {
    if (server.status === "running") return void (await transition(d.db, d, box, "ready"))
    if (server.status === "off") await d.provider.powerOn(server.id)
  }
  return POLL_MS
}

/** Destroys whatever server the failed attempt left, then provisions again or gives up. */
async function recover(d: Deps, box: BoxRow) {
  await deleteServers(d, box)
  if (box.failures > MAX_RETRIES) return
  await transition(d.db, d, box, "requested", {
    set: { serverId: null },
    message: `retry ${box.failures} of ${MAX_RETRIES}`,
  })
  return 0
}

async function destroy(d: Deps, box: BoxRow) {
  if (box.state !== "destroying") {
    await transition(d.db, d, box, "destroying")
    return 0
  }
  await deleteServers(d, box)
  await transition(d.db, d, box, "deleted", {
    set: { serverId: null, deletedAt: d.clock.now() },
  })
}

/** The recorded server and any other server labelled with this box. */
async function deleteServers(d: Deps, box: BoxRow) {
  const ids = new Set((await d.provider.list({ [BOX_ID_LABEL]: box.id })).map((s) => s.id))
  if (box.serverId) ids.add(box.serverId)
  for (const id of ids) {
    await d.provider.delete(id)
    d.log.info("box.server_deleted", { box_id: box.id, server_id: id })
  }
  if (box.serverId) await d.db.update(boxes).set({ serverId: null }).where(eq(boxes.id, box.id))
}
