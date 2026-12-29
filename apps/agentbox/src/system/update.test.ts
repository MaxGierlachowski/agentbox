import { describe, expect, test } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isNewer, newestRelease, updateCommand, updateStage } from "./update"

describe("box update", () => {
  test("release candidates order before the release", () => {
    expect(isNewer("0.1.0-rc.10", "0.1.0-rc.6")).toBe(true)
    expect(isNewer("0.1.0", "0.1.0-rc.6")).toBe(true)
    expect(isNewer("0.1.0-rc.6", "0.1.0-rc.6")).toBe(false)
    expect(isNewer("0.1.0-rc.5", "0.1.0-rc.6")).toBe(false)
  })

  test("the newest published release, drafts left out", () => {
    const releases = [
      { tag_name: "v0.1.0-rc.7", draft: true },
      { tag_name: "v0.1.0-rc.6", draft: false },
      { tag_name: "v0.1.0-rc.10", draft: false },
      { tag_name: "landing-2026", draft: false },
    ]
    expect(newestRelease(releases)).toBe("0.1.0-rc.10")
    expect(newestRelease([])).toBeNull()
  })

  test("a missing or unknown stage is none", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "stage-")), "stage")
    expect(await updateStage(file)).toBeNull()
    await writeFile(file, "restart\n")
    expect(await updateStage(file)).toBe("restart")
    await writeFile(file, "something new")
    expect(await updateStage(file)).toBeNull()
  })

  test("runs that release's install.sh, nothing else", () => {
    const argv = updateCommand("0.1.0-rc.7")
    expect(argv[0]).toBe("systemd-run")
    expect(argv.at(-1)).toBe(
      "https://github.com/MaxGierlachowski/agentbox/releases/download/v0.1.0-rc.7/install.sh",
    )
    expect(() => updateCommand("0.1.0; rm -rf /")).toThrow()
    expect(() => updateCommand("../x")).toThrow()
  })
})
