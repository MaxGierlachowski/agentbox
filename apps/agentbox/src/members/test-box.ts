import { rm } from "node:fs/promises"
import type { BoxNews } from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { Auth } from "../auth/auth"
import { type Config, paths } from "../config"
import { DeviceService } from "../devices/service"
import { Kv } from "../kv"
import type { Dial } from "../peers/line"
import { PeerService } from "../peers/service"
import { createApp } from "../server/app"
import { createRouter } from "../server/router"
import type { Services } from "../services"
import { Door, doorLine } from "../signin/door"
import { SignIn } from "../signin/service"
import { NotAnArchive } from "../system/restore"
import { ActivityLog } from "./activity"
import { Gate } from "./gate"
import { TeamMail } from "./mail"
import { MembersService, type TeamDeps, type TeamNews } from "./service"

export const PROXY = "proxy-secret-for-tests"
export const CLI = "cli-secret-token"

/** The parts of a box that decide who gets in, for tests. The rest of the services is missing. */
export function testBox(
  db: Db,
  config: Config,
  webRoot: string | null = null,
  cloud: TeamDeps["cloud"] = null,
) {
  const auth = new Auth(db, config, CLI)
  const devices = new DeviceService(db, config, auth.people)
  const activity = new ActivityLog(db, auth.people)
  const kept = new Map<string, string>()
  const secrets = {
    has: (ref: string) => kept.has(ref),
    reveal: (ref: string) => kept.get(ref) ?? "",
    set: async (ref: string, value: string) => void kept.set(ref, value),
    delete: async (ref: string) => kept.delete(ref),
  }
  const teamMail = new TeamMail({ kv: new Kv(db), secrets: secrets as never })
  /** What the box did to the outside. `asking`: for whom Ace works. */
  const seen = {
    news: [] as TeamNews,
    browserEnded: 0,
    told: [] as { person: string; title: string; section?: string }[],
    asking: null as string[] | null,
    /** What agentbox-ui heard about other boxes. */
    boxes: [] as BoxNews[],
    programs: [] as string[],
  }
  const members = new MembersService({
    ...{ db, kv: new Kv(db), auth, devices, activity, mail: teamMail },
    ...{ lanUrl: config.lanUrl, isGerman: () => false, cloud },
    live: {
      people: async (changed) => void seen.news.push(...changed),
      browser: async () => void seen.browserEnded++,
    },
    tell: (person, { title }) => void seen.told.push({ person, title }),
  })
  /** What `host apply door` does as root. */
  const applyDoor = async (domain: string | null) => {
    if (domain) await Bun.write(paths(config).door, doorLine(domain))
    else await rm(paths(config).door, { force: true })
  }
  const outside = {
    ...{ fetch: fetch as unknown, lookup: async () => ({}) as unknown },
    dial: (async () => {
      throw new Error("nobody there")
    }) as Dial,
    /** What agentbox-ui answers; null: it is not there. */
    ui: (_news: BoxNews): unknown => ({}),
  }
  const door = new Door({
    ...{ file: paths(config).door, lanUrl: config.lanUrl, isHosted: false, apply: applyDoor },
    fetch: ((url: string) => (outside.fetch as typeof fetch)(url)) as typeof fetch,
    lookup: () => outside.lookup(),
  })
  const signIn = new SignIn({
    ...{ auth, devices, members, activity },
    announce: (person, { name }) => void seen.told.push({ person, title: name }),
  })
  const peers = new PeerService({
    ...{ db, devices, activity, people: auth.people, secrets, appUrl: config.pwaUrl },
    ...{ isGerman: () => false, isConnected: async () => true, againMs: 5, lookMs: 500 },
    boxName: () => members.team().name,
    dial: (target) => outside.dial(target),
    ui: async (news) => {
      seen.boxes.push(news)
      return outside.ui(news)
    },
    tell: (person, { title, section }) => void seen.told.push({ person, title, section }),
  })
  const gate = new Gate(auth.people, async () => seen.asking)
  const catalog = { item: () => undefined }
  /** Programs: `cli.mine` is the owner's own, `cli.gh` one that Agentbox checked. Calls land in `seen`. */
  const programFlow = (flowId: string) => ({
    ...{ flowId, url: null, code: null, needsPaste: false, state: "waiting" as const },
    ...{ message: null, user: null, question: null },
  })
  const programs = {
    isOwn: (id: string) => id === "cli.mine",
    isOwnFlow: (flowId: string) => flowId === "flow-mine",
    addsOwn: (add: string[]) => add.includes("cli.mine"),
    signIn: async (id: string, command?: string) => {
      seen.programs.push(`signIn ${id}${command ? ` ${command}` : ""}`)
      return programFlow(id === "cli.mine" ? "flow-mine" : "flow-gh")
    },
  }
  const toolkit = {
    apply: async (add: string[]) => {
      seen.programs.push(`apply ${add.join(" ")}`)
      return { id: "run-1" }
    },
  }
  const onboarding = { get: () => ({ selection: {} }), installing: () => undefined }
  const flows = {
    answer: (flowId: string) => {
      seen.programs.push(`answer ${flowId}`)
      return programFlow(flowId)
    },
  }
  const services = {
    auth,
    devices,
    activity,
    members,
    teamMail,
    gate,
    catalog,
    door,
    signIn,
    peers,
    programs,
    flows,
    toolkit,
    onboarding,
  }
  const router = createRouter(services as unknown as Services, config)
  const archive = {
    download: async () => new Blob(["archive"]).stream(),
    restore: async (stream: ReadableStream) => {
      if ((await new Response(stream).text()) !== "archive") throw new NotAnArchive("Not ours")
      return []
    },
  }
  const app = createApp({
    ...{ config, auth, router, devices, gate, activity, archive, webRoot, members, door, signIn },
    peers,
    tools: {} as never,
    proxySecret: () => PROXY,
  })
  return { ...services, db, app, seen, outside, secrets: kept }
}
