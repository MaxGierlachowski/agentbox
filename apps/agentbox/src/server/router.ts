import { implement, ORPCError, withEventMeta } from "@orpc/server"
import {
  type Access,
  allows,
  BOX_REFUSAL_STATUS,
  contract,
  MISSING_RIGHT,
  MISSING_RIGHT_STATUS,
  type Procedure,
  type Target,
} from "@workspace/contract"
import type { Caller, Via } from "../auth/auth"
import type { Config } from "../config"
import { type Actor, RECORDED } from "../members/activity"
import type { Demand } from "../members/gate"
import type { Person } from "../members/people"
import { setupOverview } from "../onboarding/overview"
import { BoxRefused } from "../peers/refusal"
import type { Services } from "../services"
import { SignInRefused } from "../signin/service"

export interface RpcContext {
  identity: Caller | null
  via: Via
}

const os = implement(contract).$context<RpcContext>()

const authed = os.middleware(({ context, next }) => {
  if (!context.identity) throw new ORPCError("UNAUTHORIZED")
  return next({ context: { identity: context.identity } })
})

export const missingRight = (message: string) =>
  new ORPCError(MISSING_RIGHT, { status: MISSING_RIGHT_STATUS, message })

export const actorOf = ({ who }: Pick<Caller, "who">): Actor =>
  who ? { kind: "person", id: who.id } : { kind: "ace" }

/** Maps service errors to 400s with their message; ORPCErrors pass through. */
async function guard<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof ORPCError) throw err
    if (err instanceof BoxRefused)
      throw new ORPCError(err.reason, { status: BOX_REFUSAL_STATUS, message: err.message })
    if (err instanceof SignInRefused)
      throw new ORPCError(err.reason, { status: err.status, message: err.message })
    throw new ORPCError("BAD_REQUEST", { message: (err as Error).message })
  }
}

interface ToolkitChange {
  add: string[]
  remove: string[]
  env: Record<string, Record<string, string>>
  accept: Record<string, string>
  targets: Record<string, Target[]>
}

export function createRouter(s: Services, { boxes }: Pick<Config, "boxes"> = { boxes: false }) {
  /** What each procedure asks for is in access.ts; changes worth knowing about go into the activity. */
  const allowed = os.middleware(async ({ context, path, procedure, next }, input) => {
    // Switched off, it is as if the box did not have it.
    if (path[0] === "boxes" && !boxes) throw new ORPCError("NOT_FOUND")
    const name = path.join("/")
    const identity = context.identity as Caller
    const refused = await s.gate.procedure(identity, name, procedure["~orpc"].route.method)
    if (refused) throw missingRight(refused)
    const result = await next()
    const target = RECORDED[name as Procedure]
    // Some first only say what would be lost.
    const isDone = (result.output as { done?: boolean } | undefined)?.done !== false
    if (target && isDone) {
      const nameOf = (id: string) => s.catalog.item(id)?.name ?? id
      s.activity.record(actorOf(identity), name, target((input ?? {}) as never, nameOf))
    }
    return result
  })
  const a = os.use(authed).use(allowed)
  const demand = async (identity: Caller, access: Access, how: Demand = {}) => {
    const refused = await s.gate.refusal(identity, access, how)
    if (refused) throw missingRight(refused)
  }
  /**
   * The owner's own programs run with secrets she entered: which command runs and what it is answered is hers
   * alone (ADR 0031). Never Ace's, also when he works for her.
   */
  const ownerAlone = async (identity: Caller) => {
    if (!identity.who) throw missingRight("Only the owner can do this, in the app.")
    await demand(identity, "owner")
  }
  /** `members/*` is about people: Ace has no place in it, only the lists of names. */
  const person = ({ who }: Caller): Person => {
    if (!who) throw new Error("Only people can do this, in the app.")
    return who
  }
  /** Somebody's own device, or that of a person they manage. */
  const mayTouchDevice = ({ who }: Caller, id: string) => {
    const device = s.devices.get(id)
    if (device && who && device.userId !== who.id) s.members.managed(who, device.userId)
    return device !== null
  }
  /** Installs what is given, or everything in the saved selection. */
  const install = async (actor: string, input: Partial<ToolkitChange> = {}) => {
    // Ace himself: not while he should only answer in the setup chat.
    if (actor === "cli") s.guide.mayAct()
    const add = input.add ?? Object.values(s.onboarding.get().selection).flat()
    const run = await s.toolkit.apply(add, input.remove ?? [], actor, input)
    s.onboarding.installing(run.id)
    return run
  }
  const m = a.members
  const done = (work: () => Promise<unknown>) =>
    guard(async () => {
      await work()
      return { ok: true }
    })
  const door = () => {
    const key = s.devices.serviceKey()
    return { ...s.door.show(), key: key && { createdAt: key.createdAt } }
  }
  return os.router({
    system: {
      info: a.system.info.handler(() => s.system.info()),
      doctor: a.system.doctor.handler(() =>
        guard(async () => ({
          checks: [...(await s.system.doctor()).checks, ...s.profiles.checks()],
        })),
      ),
      services: a.system.services.handler(() => guard(() => s.system.services())),
      update: a.system.update.handler(() =>
        guard(async () => {
          const state = await s.system.update()
          const busy = state.available && !state.running && (await s.autoUpdate.busy())
          return { ...state, busy, auto: s.autoUpdate.on }
        }),
      ),
      updateAuto: a.system.updateAuto.handler(({ input }) => {
        s.autoUpdate.on = input.on
        return { ok: true }
      }),
      cloud: a.system.cloud.handler(() => s.cloudLinks),
      updateStart: a.system.updateStart.handler(({ input }) =>
        guard(() => s.system.startUpdate(input.version)),
      ),
    },
    auth: {
      me: a.auth.me.handler(({ context }) => ({
        ...context.identity,
        hasPassword: Boolean(
          (context.identity.who ? s.auth.people.get(context.identity.who.id) : s.auth.owner())
            ?.passwordHash,
        ),
      })),
      changePassword: a.auth.changePassword.handler(({ input, context }) =>
        guard(async () => {
          await s.members.setPassword(person(context.identity), input, {
            ...{ session: null, device: null },
          })
          return { ok: true }
        }),
      ),
    },
    admin: {
      issueOtp: a.admin.issueOtp.handler(({ input }) => {
        if (input.purpose === "claim" && s.auth.hasOwner())
          throw new ORPCError("CONFLICT", {
            message: "The box is already claimed; use `agentbox reset-owner`.",
          })
        if (input.purpose === "reset" && !s.auth.hasOwner())
          throw new ORPCError("CONFLICT", {
            message: "Nobody has claimed the box yet; use `agentbox otp`.",
          })
        const { otp, expiresAt } = s.auth.issueOtp(input.purpose)
        return { otp, expiresAt: expiresAt.toISOString() }
      }),
    },
    onboarding: {
      get: a.onboarding.get.handler(() => s.onboarding.get()),
      save: a.onboarding.save.handler(({ input, context }) =>
        guard(async () => {
          const about = [input.name, input.about, input.roles, input.language, input.timezone]
          if (about.some((fact) => fact !== undefined))
            await demand(context.identity, "ace.manage", { changes: true })
          const state = s.onboarding.save(input)
          if (input.timezone) await s.applyTimezone()
          // Answers changed after the setup reach the instructions right away.
          if (state.finishedAt && about.some((fact) => fact !== undefined))
            await s.soul.refreshAll(s.profiles.slugs())
          return state
        }),
      ),
      complete: a.onboarding.complete.handler(() =>
        guard(async () => {
          // Our SOUL gets fresh box facts and a missing / stock SOUL is replaced; a SOUL the user
          // brought (imported Hermes home) is never touched.
          await s.soul.ensure()
          const { finishedAt } = s.onboarding.get()
          // Only the first time: the owner may have changed or removed them since.
          if (!finishedAt) void s.startRoutines()
          const done = s.onboarding.complete()
          await s.applyTimezone()
          return done
        }),
      ),
      overview: a.onboarding.overview.handler(({ input }) =>
        guard(() => setupOverview(s, input?.all)),
      ),
      dismiss: a.onboarding.dismiss.handler(({ input }) => s.onboarding.dismiss(input.id)),
      ideas: a.onboarding.ideas.handler(() => ({
        ideas: s.onboarding.ideas((roles) => s.catalog.suggest({ roles, refine: false })),
      })),
    },
    guide: {
      get: a.guide.get.handler(() => s.guide.get()),
      start: a.guide.start.handler(({ context }) =>
        guard(async () => {
          // The assistant should know its name before the first answer; the chat does not wait.
          void s.soul.ensure().catch(() => undefined)
          const { onboarding, catalog } = s
          if (onboarding.applyTemplate((roles) => catalog.suggest({ roles, refine: false }))) {
            if (onboarding.template) void s.profiles.createFrom(onboarding.template)
            // The step for skills shows a failed install and offers it again.
            await install(context.identity.login).catch(() => undefined)
          }
          return s.guide.get()
        }),
      ),
      send: a.guide.send.handler(({ input }) => guard(() => s.guide.send(input.text))),
      approve: a.guide.approve.handler(({ input }) =>
        guard(() => s.guide.approve(input.id, input.choice)),
      ),
      retry: a.guide.retry.handler(() => guard(() => s.guide.retry())),
    },
    ai: {
      status: a.ai.status.handler(() => guard(() => s.ai.status())),
      connected: a.ai.connected.handler(async () => {
        const connected = s.ai.connected()
        return { connected, ready: connected && (await s.guide.reachable()) }
      }),
      accountLoginStart: a.ai.accountLoginStart.handler(({ input }) =>
        guard(() => s.ai.accountLoginStart(input.label)),
      ),
      accountLoginFinish: a.ai.accountLoginFinish.handler(({ input }) =>
        guard(() => s.ai.accountLoginFinish(input.flowId, input.code)),
      ),
      hermesLoginStart: a.ai.hermesLoginStart.handler(({ input }) =>
        guard(() => s.ai.hermesLoginStart(input.model)),
      ),
      accountRemove: a.ai.accountRemove.handler(({ input }) =>
        guard(() => s.ai.accountRemove(input.slug)),
      ),
      accountSetDefault: a.ai.accountSetDefault.handler(({ input }) =>
        guard(() => s.ai.accountSetDefault(input.slug)),
      ),
      connections: a.ai.connections.handler(() => guard(() => s.agentHomes.connections())),
      setConnections: a.ai.setConnections.handler(({ input }) =>
        guard(() => s.agentHomes.setConnections(input.enabled)),
      ),
      setConnectionTrust: a.ai.setConnectionTrust.handler(({ input }) =>
        guard(() => s.agentHomes.setTrust(input.name, input.trusted)),
      ),
      setApiKey: a.ai.setApiKey.handler(({ input }) => guard(() => s.ai.setApiKey(input))),
      removeApiKey: a.ai.removeApiKey.handler(({ input }) =>
        guard(() => s.ai.removeApiKey(input.provider)),
      ),
      setHermesModel: a.ai.setHermesModel.handler(({ input }) =>
        guard(() => s.ai.setHermesModel(input)),
      ),
      probe: a.ai.probe.handler(() => guard(() => s.ai.probe())),
    },
    flows: {
      get: a.flows.get.handler(({ input }) => guard(() => s.flows.get(input.flowId))),
      cancel: a.flows.cancel.handler(({ input }) => guard(() => s.flows.cancel(input.flowId))),
    },
    catalog: {
      search: a.catalog.search.handler(({ input }) => guard(() => s.catalog.search(input))),
      get: a.catalog.get.handler(({ input }) => guard(() => s.catalog.get(input.id))),
      suggest: a.catalog.suggest.handler(({ input }) => guard(() => s.catalog.suggest(input))),
      find: a.catalog.find.handler(({ input }) => guard(() => s.directory.find(input))),
      fitting: a.catalog.fitting.handler(() => guard(() => s.directory.fitting())),
      look: a.catalog.look.handler(({ input }) => guard(() => s.directory.look(input.id))),
      repoSkills: a.catalog.repoSkills.handler(({ input }) =>
        guard(() => s.directory.repoSkills(input.url)),
      ),
    },
    toolkit: {
      get: a.toolkit.get.handler(() => guard(() => s.toolkit.get())),
      apply: a.toolkit.apply.handler(async ({ input, context }) => {
        // A program of the owner's own runs foreign code with all rights of the box's user (ADR 0031).
        if (s.programs.addsOwn(input.add ?? [], input.accept ?? {}))
          await ownerAlone(context.identity)
        return guard(() => install(context.identity.login, input))
      }),
      connect: a.toolkit.connect.handler(({ input }) =>
        guard(() => s.toolkit.connect(input.id, input.origin)),
      ),
      signOut: a.toolkit.signOut.handler(({ input }) => guard(() => s.toolkit.signOut(input.id))),
      connections: a.toolkit.connections.handler(() => guard(() => s.toolkit.connections())),
      check: a.toolkit.check.handler(({ input }) => guard(() => s.toolkit.check(input.id))),
      targets: a.toolkit.targets.handler(() => guard(() => s.toolkit.targets())),
      setTargets: a.toolkit.setTargets.handler(({ input }) =>
        guard(() => s.toolkit.setTargets({ [input.id]: input.targets })),
      ),
      addServer: a.toolkit.addServer.handler(({ input, context }) =>
        guard(() => s.toolkit.addServer(input, context.identity.login)),
      ),
    },
    writes: {
      // They belong to no project.
      list: a.writes.list.handler(async ({ context }) => {
        await demand(context.identity, "approvals.answer", { allProjects: true })
        return s.writes.list()
      }),
      answer: a.writes.answer.handler(({ input, context }) =>
        guard(async () => {
          await demand(context.identity, "approvals.answer", { allProjects: true })
          return s.writes.answer(input.id, input.allow)
        }),
      ),
    },
    skills: {
      table: a.skills.table.handler(() => guard(() => s.skillTable.get())),
      saveTable: a.skills.saveTable.handler(({ input, context }) =>
        guard(() => s.skillTable.save(input.targets, context.identity.login, input.accept)),
      ),
    },
    soul: {
      get: a.soul.get.handler(() => guard(() => s.soul.get())),
      save: a.soul.save.handler(({ input }) => guard(() => s.soul.save(input.markdown))),
      regenerate: a.soul.regenerate.handler(() => guard(() => s.soul.regenerate())),
      rules: a.soul.rules.handler(() => guard(() => s.soul.rules())),
      saveRules: a.soul.saveRules.handler(({ input }) =>
        guard(async () => {
          const saved = await s.soul.saveRules(input.rules)
          s.onboarding.save({ completed: ["soul"] })
          return saved
        }),
      ),
      templateUrl: a.soul.templateUrl.handler(() => guard(() => s.templateUrl())),
    },
    clis: {
      status: a.clis.status.handler(() => guard(() => s.clis.status())),
      authStart: a.clis.authStart.handler(({ input }) =>
        guard(() => s.clis.authStart(input.cli, input.host)),
      ),
      setToken: a.clis.setToken.handler(({ input }) =>
        guard(() => s.clis.setToken(input.cli, input.host, input.token)),
      ),
      signOut: a.clis.signOut.handler(({ input, context }) =>
        guard(async () => {
          // They hold a copy of the login.
          const remove = [...s.toolkit.installed()].filter(
            (id) => s.catalog.item(id)?.auth.from === `cli.${input.cli}`,
          )
          if (remove.length) await s.toolkit.apply([], remove, context.identity.login)
          const message = await s.git.signOut(input.cli, input.host)
          await s.soul.refreshAll(s.profiles.slugs())
          return { ok: true, message }
        }),
      ),
    },
    programs: {
      list: a.programs.list.handler(() => guard(() => s.programs.list())),
      look: a.programs.look.handler(({ input }) =>
        guard(() => s.programs.look(input.text, input.command)),
      ),
      configure: a.programs.configure.handler(({ input }) =>
        guard(() => s.programs.configure(input)),
      ),
      screen: a.programs.screen.handler(({ input }) =>
        guard(() => s.programs.screen(input.flowId)),
      ),
      type: a.programs.type.handler(({ input }) =>
        guard(() => s.programs.type(input.flowId, input)),
      ),
      signIn: a.programs.signIn.handler(async ({ input, context }) => {
        if (s.programs.isOwn(input.id)) await ownerAlone(context.identity)
        return guard(() => s.programs.signIn(input.id, input.command))
      }),
      answer: a.programs.answer.handler(async ({ input, context }) => {
        if (s.programs.isOwnFlow(input.flowId)) await ownerAlone(context.identity)
        return guard(() => s.flows.answer(input.flowId, input))
      }),
      signOut: a.programs.signOut.handler(({ input }) => guard(() => s.programs.signOut(input.id))),
    },
    git: {
      identity: a.git.identity.handler(() => guard(() => s.git.identity())),
      setIdentity: a.git.setIdentity.handler(({ input }) => guard(() => s.git.setIdentity(input))),
    },
    ssh: {
      status: a.ssh.status.handler(() => guard(() => s.git.sshStatus())),
      generate: a.ssh.generate.handler(() => guard(() => s.git.sshGenerate())),
      replace: a.ssh.replace.handler(({ input }) => guard(() => s.git.sshReplace(input.confirm))),
      register: a.ssh.register.handler(({ input }) => guard(() => s.git.sshRegister(input.host))),
      check: a.ssh.check.handler(({ input }) => guard(() => s.git.sshCheck(input.host))),
    },
    repos: {
      list: a.repos.list.handler(({ input }) => guard(() => s.git.listRemote(input.host))),
      local: a.repos.local.handler(() => guard(() => s.git.listLocal())),
      clone: a.repos.clone.handler(({ input, context }) =>
        guard(() => s.git.clone(input.repos, context.identity.login, input.projects)),
      ),
      remove: a.repos.remove.handler(({ input }) =>
        guard(() => s.git.remove(input.path, input.confirm)),
      ),
    },
    profiles: {
      list: a.profiles.list.handler(() => guard(() => s.profiles.list())),
      draft: a.profiles.draft.handler(() => guard(() => s.profiles.draft())),
      create: a.profiles.create.handler(({ input }) => guard(() => s.profiles.create(input))),
      remove: a.profiles.remove.handler(({ input }) => guard(() => s.profiles.remove(input.slug))),
    },
    browser: {
      status: a.browser.status.handler(() => guard(() => s.browser.status())),
      setLock: a.browser.setLock.handler(({ input }) =>
        guard(() => s.browser.setLock(input.locked)),
      ),
      open: a.browser.open.handler(({ input }) => guard(() => s.browser.open(input.url))),
    },
    workflows: {
      list: a.workflows.list.handler(() => s.workflows.list()),
      start: a.workflows.start.handler(({ input }) =>
        guard(async () => {
          await s.workflows.start(input)
          return { ok: true }
        }),
      ),
      stop: a.workflows.stop.handler(({ input }) =>
        guard(async () => {
          await s.workflows.stop(input.name)
          return { ok: true }
        }),
      ),
    },
    devices: {
      list: a.devices.list.handler(({ input, context }) =>
        guard(() => {
          const { who } = context.identity
          if (!who) return s.devices.list()
          const of = input?.person ?? who.id
          if (of !== who.id) s.members.managed(who, of)
          return s.devices.list(of)
        }),
      ),
      pairStart: a.devices.pairStart.handler(({ input, context }) =>
        guard(() => {
          const { who } = context.identity
          const owner = s.auth.people.owner()
          if (!who && !owner) throw new Error("Nobody has claimed this box yet.")
          return s.devices.pairStart(input.kind, who ?? s.auth.people.person(owner as never))
        }),
      ),
      rename: a.devices.rename.handler(({ input, context }) =>
        guard(() => ({
          ok: mayTouchDevice(context.identity, input.id) && s.devices.rename(input.id, input.name),
        })),
      ),
      revoke: a.devices.revoke.handler(({ input, context }) =>
        guard(async () => {
          const device = s.devices.get(input.id)
          if (!mayTouchDevice(context.identity, input.id)) return { ok: false }
          const ok = await s.devices.revoke(input.id)
          s.activity.record(actorOf(context.identity), "devices/revoke", device?.name)
          return { ok }
        }),
      ),
      add: a.devices.add.handler(({ input, context }) =>
        guard(() => s.signIn.addDevice(person(context.identity).id, input)),
      ),
      confirm: a.devices.confirm.handler(({ context }) => {
        const { device } = context.identity
        if (device) s.devices.confirm(device)
        return { ok: device !== null }
      }),
    },
    signin: {
      door: a.signin.door.handler(door),
      saveDoor: a.signin.saveDoor.handler(({ input }) =>
        guard(async () => {
          await s.door.save(input.domain)
          return door()
        }),
      ),
      checkDoor: a.signin.checkDoor.handler(() => guard(() => s.door.check())),
      makeKey: a.signin.makeKey.handler(() =>
        guard(async () => {
          const { endpointId, relay } = await s.devices.connection()
          return { key: await s.devices.makeServiceKey(), endpointId, relay }
        }),
      ),
      removeKey: a.signin.removeKey.handler(async () => {
        await s.devices.removeServiceKey()
        return door()
      }),
    },
    relay: {
      get: a.relay.get.handler(() => s.relay.inUse()),
      settings: a.relay.settings.handler(() => s.relay.settings()),
      check: a.relay.check.handler(({ input }) =>
        guard(async () => ({ result: await s.relay.check(input) })),
      ),
      save: a.relay.save.handler(({ input }) =>
        guard(async () => ({ result: await s.relay.save(input.relay) })),
      ),
    },
    members: {
      me: m.me.handler(({ context }) =>
        guard(() => s.members.me(person(context.identity), context.identity.device)),
      ),
      updateMe: m.updateMe.handler(({ input, context }) =>
        guard(() => s.members.updateMe(person(context.identity), input, context.identity.device)),
      ),
      setPassword: m.setPassword.handler(({ input, context }) =>
        guard(() => s.members.setPassword(person(context.identity), input, context.identity)),
      ),
      directory: m.directory.handler(() => s.members.directory()),
      list: m.list.handler(() => s.members.list()),
      sync: m.sync.handler(() => guard(() => s.members.sync())),
      update: m.update.handler(({ input, context }) =>
        guard(() => s.members.update(person(context.identity), input)),
      ),
      suspend: m.suspend.handler(({ input, context }) =>
        guard(() => s.members.suspend(person(context.identity), input.id, input.suspended)),
      ),
      remove: m.remove.handler(({ input, context }) =>
        done(() => s.members.remove(person(context.identity), input.id)),
      ),
      resetLink: m.resetLink.handler(({ input, context }) =>
        guard(() => s.members.resetLink(person(context.identity), input.id)),
      ),
      transfer: m.transfer.handler(({ input, context }) =>
        done(() => s.members.transfer(person(context.identity), input.id)),
      ),
      invites: m.invites.handler(() => s.members.invites()),
      invite: m.invite.handler(({ input, context }) =>
        guard(() => s.members.invite(person(context.identity), input)),
      ),
      inviteSend: m.inviteSend.handler(({ input, context }) =>
        done(() => s.members.inviteSend(person(context.identity), input.id, input.link)),
      ),
      inviteRenew: m.inviteRenew.handler(({ input, context }) =>
        guard(() => s.members.inviteRenew(person(context.identity), input.id)),
      ),
      inviteRevoke: m.inviteRevoke.handler(({ input, context }) =>
        done(() => s.members.inviteRevoke(person(context.identity), input.id)),
      ),
      roles: m.roles.handler(() => s.members.roles()),
      saveRole: m.saveRole.handler(({ input, context }) =>
        guard(() => s.members.saveRole(person(context.identity), input)),
      ),
      removeRole: m.removeRole.handler(({ input, context }) =>
        done(() => s.members.removeRole(person(context.identity), input.id, input.instead)),
      ),
      team: m.team.handler(() => s.members.team()),
      saveTeam: m.saveTeam.handler(({ input, context }) =>
        guard(() => s.members.saveTeam(person(context.identity), input.name)),
      ),
      activity: m.activity.handler(({ input }) => s.activity.list(input)),
      mail: m.mail.handler(() => s.teamMail.state()),
      saveMail: m.saveMail.handler(({ input, context }) =>
        guard(async () => {
          const saved = await s.teamMail.save(input.server)
          const host = input.server?.host ?? null
          s.activity.record(actorOf(context.identity), "members/saveMail", host)
          return saved
        }),
      ),
      testMail: m.testMail.handler(({ input }) =>
        done(() =>
          s.teamMail.send({
            to: input.to,
            subject: "Agentbox",
            text: "This is a test. Your Agentbox can send invitations by mail.\n",
          }),
        ),
      ),
    },
    boxes: {
      list: a.boxes.list.handler(({ context }) =>
        s.peers.list(
          context.identity.who !== null && allows(context.identity.who, "boxes.connect"),
        ),
      ),
      invite: a.boxes.invite.handler(({ context }) =>
        guard(() => s.peers.invite(person(context.identity))),
      ),
      inviteRevoke: a.boxes.inviteRevoke.handler(({ input, context }) =>
        done(() => s.peers.inviteRevoke(person(context.identity), input.id)),
      ),
      inviteRestore: a.boxes.inviteRestore.handler(({ input, context }) =>
        guard(() => s.peers.inviteRestore(person(context.identity), input.id)),
      ),
      look: a.boxes.look.handler(({ input }) => guard(() => s.peers.look(input.link))),
      accept: a.boxes.accept.handler(({ input, context }) =>
        guard(() => s.peers.accept(person(context.identity), input)),
      ),
      confirm: a.boxes.confirm.handler(({ input, context }) =>
        guard(() => s.peers.confirm(person(context.identity), input.id)),
      ),
      reject: a.boxes.reject.handler(({ input, context }) =>
        done(() => s.peers.reject(person(context.identity), input.id)),
      ),
      update: a.boxes.update.handler(({ input }) => guard(() => s.peers.update(input))),
      end: a.boxes.end.handler(({ input, context }) =>
        guard(() => s.peers.end(person(context.identity), input.id)),
      ),
    },
    runs: {
      list: a.runs.list.handler(({ input }) => s.runs.list(input.limit)),
      get: a.runs.get.handler(({ input }) => {
        try {
          return { ...s.runs.get(input.id), steps: s.runs.steps(input.id) }
        } catch {
          throw new ORPCError("NOT_FOUND")
        }
      }),
      cancel: a.runs.cancel.handler(({ input }) => ({ ok: s.runs.cancel(input.id) })),
      events: a.runs.events.handler(async function* ({ input, context, lastEventId, signal }) {
        const from = lastEventId === undefined ? 0 : Number(lastEventId) + 1
        const { who } = context.identity
        for await (const event of s.runs.stream(input.id, from, signal)) {
          // Rights can end while somebody watches.
          if (who && !s.auth.people.inside(who.id)) return
          yield withEventMeta(event, { id: String(event.seq) })
        }
      }),
    },
  })
}

export type AppRouter = ReturnType<typeof createRouter>
