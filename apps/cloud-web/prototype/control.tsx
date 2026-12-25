import { ChevronRight } from "lucide-react"
import { useState } from "react"
import { cn } from "./kit"
import { currentBox, DOMAIN, isReady, type State, store, useProto } from "./state"

/** A built box, so a jump lands somewhere that works. */
function withBox(ready: boolean, setup: boolean): Partial<State> {
  const s = store.get()
  const old = currentBox(s)
  const buildAt = ready ? Date.now() - 600_000 : Date.now()
  const box = {
    ...(old ?? {
      id: "box-1",
      name: s.draft.name,
      location: s.draft.location,
      trial: true,
      createdAt: Date.now(),
    }),
    buildAt: ready && old && isReady(old) ? old.buildAt : buildAt,
    stopped: false,
    restartAt: undefined,
    setup: setup || (old?.setup ?? false),
  }
  return {
    box: box.id,
    building: box.id,
    boxes: old ? s.boxes.map((b) => (b.id === box.id ? box : b)) : [box],
    user: { ...s.user, via: s.user.via || "Google" },
  }
}

const JUMPS: [string, () => Partial<State>][] = [
  ["Sign up", () => ({ stage: "signup" })],
  ["Configure your box", () => ({ stage: "configure" })],
  ["Building", () => ({ ...withBox(false, false), stage: "building" })],
  ["Meet Ace, box not ready yet", () => ({ ...withBox(false, false), stage: "intro" })],
  [
    "Conversation with Ace",
    () => ({
      ...withBox(true, false),
      stage: "chat",
      chatAt: 0,
      open: {},
      data: {},
      first: null,
      run: store.get().run + 1,
    }),
  ],
  ["Board with open steps", () => ({ ...withBox(true, true), stage: "app", settings: null })],
  ["Settings in the box", () => ({ ...withBox(true, true), stage: "app", settings: "overview" })],
  ["All boxes", () => ({ ...withBox(true, true), stage: "saas", page: "boxes" })],
  ["Billing", () => ({ ...withBox(true, true), stage: "saas", page: "billing" })],
]

/** Not part of the product: start over, jump and skip the waiting. */
export function Control() {
  const s = useProto()
  const [open, setOpen] = useState(false)
  const box = currentBox(s)
  const run = (patch: Partial<State>) => {
    store.set(patch)
    setOpen(false)
  }
  const item =
    "flex min-h-10 w-full cursor-pointer items-center rounded-lg px-3 text-left text-[13.5px] hover:bg-white/10"
  return (
    <div className="pointer-events-none fixed inset-y-0 left-0 z-[60] flex items-center">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Prototype menu"
        onClick={() => setOpen(!open)}
        className="pointer-events-auto flex h-20 w-[15px] cursor-pointer items-center justify-center rounded-r-lg border border-[rgba(255,255,255,.18)] border-l-0 bg-[#1b1b22]/80 text-[#c9c9d4]"
      >
        <span className="font-medium text-[9px] tracking-wide [writing-mode:vertical-rl]">
          Prototype
        </span>
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close menu"
            className="pointer-events-auto fixed inset-0 -z-10 bg-black/40"
            onClick={() => setOpen(false)}
          />
          <div className="proto-pop pointer-events-auto ml-2 max-h-[90dvh] w-72 overflow-y-auto rounded-2xl border border-hairline-strong bg-surface-raised p-2 text-ink shadow-2xl">
            <p className="px-3 pt-2 pb-1 text-ink-faint text-xs">
              Not part of the product. Jump to
            </p>
            {JUMPS.map(([label, to]) => (
              <button key={label} type="button" className={item} onClick={() => run(to())}>
                {label}
                <ChevronRight className="ml-auto size-3.5 text-ink-faint" />
              </button>
            ))}
            <div className="my-1.5 h-px bg-hairline" />
            {box && !isReady(box) && !box.stopped && (
              <button
                type="button"
                className={item}
                onClick={() =>
                  run({
                    boxes: s.boxes.map((b) => ({
                      ...b,
                      buildAt: b.buildAt - 75_000,
                      restartAt: undefined,
                    })),
                  })
                }
              >
                Finish the build now
              </button>
            )}
            <button type="button" className={item} onClick={() => run({ sample: !s.sample })}>
              {s.sample ? "Board of a new box" : "Board with a week of work"}
            </button>
            <button
              type="button"
              className={cn(item, "text-danger")}
              onClick={() => {
                store.reset()
                setOpen(false)
              }}
            >
              Start over from the sign up
            </button>
            <p className="px-3 pt-1 pb-2 text-ink-faint text-xs leading-relaxed">
              All sign ins, payments and answers are simulated.{" "}
              {box ? `${box.name}.${DOMAIN} does not exist.` : ""}
            </p>
          </div>
        </>
      )}
    </div>
  )
}
