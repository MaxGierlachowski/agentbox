import { expect, test } from "bun:test"
import { defaultOnboarding } from "../onboarding/service"
import { describeState } from "./state"

test("the model sees what is done, what is missing and what waits for a sign-in", () => {
  const text = describeState({
    owner: "Ada",
    onboarding: {
      ...defaultOnboarding(),
      language: "German",
      completed: ["ai", "role"],
      roles: ["developer"],
      about: "I build web apps",
      selection: { skills: ["skill.github"], mcps: ["mcp.github"], clis: ["cli.gh"] },
    },
    installed: new Set(["skill.github", "cli.gh"]),
    run: { status: "running" },
    needsSignIn: [{ id: "cli.gh", name: "GitHub CLI" }],
    signedIn: ["GitHub as ada"],
    repos: ["ada/shop"],
    greeting: "Hi Ada!",
    template: null,
  })
  expect(text).toContain("Language: German")
  expect(text).toContain("Completed: ai, role. Skipped: none.")
  expect(text).toContain("Installed: 2 of 3. Not installed: mcp.github.")
  expect(text).toContain("Install: running in the background.")
  expect(text).toContain("GitHub CLI (cli.gh)")
  expect(text).toContain("Signed in to: GitHub as ada. Repositories on the box: ada/shop.")
  expect(text).toContain('"Hi Ada!"')
})
