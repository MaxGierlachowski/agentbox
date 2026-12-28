import { expect, test } from "bun:test"
import { Hermes } from "./hermes"

const LIST = `* web                      Web  [1 folder(s)]
  my-app                   My App (old)  [2 folder(s)]
`
const SHOW: Record<string, string> = {
  web: `web  [p_1]
  name:    Web
  primary: /work/web
  folders:
    * /work/web
`,
  "my-app": `my-app  [p_2]
  name:    My App (old)
  folders:
    * /work/app
      /work/docs (Docs)
`,
}

/** Prints what `hermes project` of the pinned version prints. */
class Fake extends Hermes {
  changes: string[] = []
  override async runOk(args: string[]) {
    const [, verb = "", slug = ""] = args
    if (verb !== "list" && verb !== "show") this.changes.push(args.join(" "))
    return { code: 0, stdout: verb === "list" ? LIST : (SHOW[slug] ?? ""), stderr: "" }
  }
}

test("the project of a deleted folder is archived, or only loses that folder", async () => {
  const hermes = new Fake("/home/x/.hermes")
  await hermes.removeProject("/work/web")
  await hermes.removeProject("/work/docs")
  await hermes.removeProject("/work/other")
  expect(hermes.changes).toEqual(["project archive web", "project remove-folder my-app /work/docs"])
})

test("a repository joins the project of that name, or creates it", async () => {
  const hermes = new Fake("/home/x/.hermes")
  await hermes.addToProject("New", "/work/new", true)
  await hermes.addToProject("my app (old)", "/work/ui", false)
  await hermes.addToProject("Web", "/work/site", true)
  expect(hermes.changes).toEqual([
    "project create -- New /work/new",
    "project add-folder my-app /work/ui",
    "project add-folder --primary web /work/site",
  ])
})
