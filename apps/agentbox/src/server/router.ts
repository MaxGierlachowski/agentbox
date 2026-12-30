import { implement, ORPCError, withEventMeta } from "@orpc/server"
import { contract, type Identity, type Target } from "@workspace/contract"
import type { Via } from "../auth/auth"
import { setupOverview } from "../onboarding/overview"
import type { Services } from "../services"

export interface RpcContext {
  identity: Identity | null
  via: Via
}

const os = implement(contract).$context<RpcContext>()

const authed = os.middleware(({ context, next }) => {
  if (!context.identity) throw new ORPCError("UNAUTHORIZED")
  return next({ context: { identity: context.identity } })
})

/** Not Ace: only the owner decides who may use what, and what comes from outside. */
const ownerOnly = os.middleware(({ context, next }) => {
  if (context.identity?.via === "cli")
    throw new ORPCError("FORBIDDEN", { message: "Only the owner can do this, in the app." })
  return next()
})

const cliOnly = os.middleware(({ context, next }) => {
  if (context.identity?.via !== "cli") throw new ORPCError("FORBIDDEN")
  return next()
})

/** Maps service errors to 400s with their message; ORPCErrors pass through. */
async function guard<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof ORPCError) throw err
    throw new ORPCError("BAD_REQUEST", { message: (err as Error).message })
  }
}

/** The app takes a 404 for a box without a team and shows none; the edge then asks for an update of the box. */
const noTeamYet = (): never => {
  throw new ORPCError("NOT_FOUND")
}

interface ToolkitChange {
  add: string[]
  remove: string[]
  env: Record<string, Record<string, string>>
  accept: Record<string, string>
  targets: Record<string, Target[]>
}

export function createRouter(s: Services) {
  const a = os.use(authed)
  /** Installs what is given, or everything in the saved selection. */
  const install = async (actor: string, input: Partial<ToolkitChange> = {}) => {
    // Ace himself: not while he should only answer in the setup chat.
    if (actor === "cli") s.guide.mayAct()
    const add = input.add ?? Object.values(s.onboarding.get().selection).flat()
    const run = await s.toolkit.apply(add, input.remove ?? [], actor, input)
    s.onboarding.installing(run.id)
    return run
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
        hasPassword: s.auth.hasPassword(),
      })),
      changePassword: a.auth.changePassword.handler(({ input }) =>
        guard(async () => {
          if (!(await s.auth.verifyPassword(input.current)))
            throw new Error("The current password is wrong")
          await s.auth.setPassword(input.next)
          return { ok: true }
        }),
      ),
    },
    admin: {
      issueOtp: a.admin.issueOtp.use(cliOnly).handler(({ input }) => {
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
      save: a.onboarding.save.handler(({ input }) =>
        guard(async () => {
          const state = s.onboarding.save(input)
          if (input.timezone) await s.applyTimezone()
          // Answers changed after the setup reach the instructions right away.
          const facts = [input.name, input.about, input.roles, input.language, input.timezone]
          if (state.finishedAt && facts.some((f) => f !== undefined))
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
      apply: a.toolkit.apply.handler(({ input, context }) =>
        guard(() => install(context.identity.login, input)),
      ),
      connect: a.toolkit.connect.handler(({ input }) =>
        guard(() => s.toolkit.connect(input.id, input.origin)),
      ),
      signOut: a.toolkit.signOut
        .use(ownerOnly)
        .handler(({ input }) => guard(() => s.toolkit.signOut(input.id))),
      connections: a.toolkit.connections.handler(() => guard(() => s.toolkit.connections())),
      check: a.toolkit.check.handler(({ input }) => guard(() => s.toolkit.check(input.id))),
      targets: a.toolkit.targets.handler(() => guard(() => s.toolkit.targets())),
      setTargets: a.toolkit.setTargets
        .use(ownerOnly)
        .handler(({ input }) => guard(() => s.toolkit.setTargets({ [input.id]: input.targets }))),
      addServer: a.toolkit.addServer
        .use(ownerOnly)
        .handler(({ input, context }) =>
          guard(() => s.toolkit.addServer(input, context.identity.login)),
        ),
    },
    writes: {
      list: a.writes.list.handler(() => s.writes.list()),
      answer: a.writes.answer
        .use(ownerOnly)
        .handler(({ input }) => guard(() => s.writes.answer(input.id, input.allow))),
    },
    skills: {
      table: a.skills.table.handler(() => guard(() => s.skillTable.get())),
      saveTable: a.skills.saveTable
        .use(ownerOnly)
        .handler(({ input, context }) =>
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
      look: a.programs.look
        .use(ownerOnly)
        .handler(({ input }) => guard(() => s.programs.look(input.text))),
      signIn: a.programs.signIn.handler(({ input }) =>
        guard(() => s.programs.signIn(input.id, input.command)),
      ),
      answer: a.programs.answer
        .use(ownerOnly)
        .handler(({ input }) => guard(() => s.flows.answer(input.flowId, input))),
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
      list: a.devices.list.handler(() => s.devices.list()),
      pairStart: a.devices.pairStart.handler(({ input, context }) =>
        guard(() => s.devices.pairStart(input.kind, context.identity)),
      ),
      rename: a.devices.rename.handler(({ input }) => ({
        ok: s.devices.rename(input.id, input.name),
      })),
      revoke: a.devices.revoke.handler(({ input }) =>
        guard(async () => ({ ok: await s.devices.revoke(input.id) })),
      ),
      add: a.devices.add.handler(noTeamYet),
      confirm: a.devices.confirm.handler(noTeamYet),
    },
    signin: {
      door: a.signin.door.handler(noTeamYet),
      saveDoor: a.signin.saveDoor.handler(noTeamYet),
      checkDoor: a.signin.checkDoor.handler(noTeamYet),
      makeKey: a.signin.makeKey.handler(noTeamYet),
      removeKey: a.signin.removeKey.handler(noTeamYet),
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
    // The contract is there, the team is not yet (docs/adr/0025).
    members: {
      me: a.members.me.handler(noTeamYet),
      updateMe: a.members.updateMe.handler(noTeamYet),
      setPassword: a.members.setPassword.handler(noTeamYet),
      directory: a.members.directory.handler(noTeamYet),
      list: a.members.list.handler(noTeamYet),
      sync: a.members.sync.handler(noTeamYet),
      update: a.members.update.handler(noTeamYet),
      suspend: a.members.suspend.handler(noTeamYet),
      remove: a.members.remove.handler(noTeamYet),
      resetLink: a.members.resetLink.handler(noTeamYet),
      transfer: a.members.transfer.handler(noTeamYet),
      invites: a.members.invites.handler(noTeamYet),
      invite: a.members.invite.handler(noTeamYet),
      inviteSend: a.members.inviteSend.handler(noTeamYet),
      inviteRenew: a.members.inviteRenew.handler(noTeamYet),
      inviteRevoke: a.members.inviteRevoke.handler(noTeamYet),
      roles: a.members.roles.handler(noTeamYet),
      saveRole: a.members.saveRole.handler(noTeamYet),
      removeRole: a.members.removeRole.handler(noTeamYet),
      team: a.members.team.handler(noTeamYet),
      saveTeam: a.members.saveTeam.handler(noTeamYet),
      activity: a.members.activity.handler(noTeamYet),
      mail: a.members.mail.handler(noTeamYet),
      saveMail: a.members.saveMail.handler(noTeamYet),
      testMail: a.members.testMail.handler(noTeamYet),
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
      events: a.runs.events.handler(async function* ({ input, lastEventId, signal }) {
        const from = lastEventId === undefined ? 0 : Number(lastEventId) + 1
        for await (const event of s.runs.stream(input.id, from, signal)) {
          yield withEventMeta(event, { id: String(event.seq) })
        }
      }),
    },
  })
}

export type AppRouter = ReturnType<typeof createRouter>
