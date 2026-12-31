import { expect, test } from "bun:test"
import { binOfFile, binOfScript, pickAsset, sourceIn, versionIn } from "./sources"

test("reads where a program comes from, the way its instructions say it", () => {
  expect(sourceIn("curl -fsSL https://proton.me/download/pass-cli/install.sh | bash")).toEqual({
    ...{ kind: "script", url: "https://proton.me/download/pass-cli/install.sh", shell: "bash" },
  })
  expect(sourceIn("curl -sSf https://sh.rustup.rs | sh -s -- -y")).toMatchObject({
    ...{ kind: "script", url: "https://sh.rustup.rs", shell: "sh" },
  })
  expect(sourceIn('bash -c "$(curl -fsSL https://x.dev/install.sh)"')).toMatchObject({
    ...{ kind: "script", shell: "bash" },
  })
  expect(sourceIn("wget -qO- https://x.dev/i.sh | sudo bash")).toMatchObject({ kind: "script" })
  expect(sourceIn("https://proton.me/download/pass-cli/2.8.2/pass-cli-linux-x86_64")).toEqual({
    ...{ kind: "download", url: "https://proton.me/download/pass-cli/2.8.2/pass-cli-linux-x86_64" },
  })
  expect(sourceIn("https://github.com/cli/cli")).toEqual({
    ...{ kind: "github", owner: "cli", repo: "cli", tag: null },
  })
  expect(sourceIn("https://github.com/cli/cli/releases/tag/v2.60.0")).toMatchObject({
    ...{ kind: "github", tag: "v2.60.0" },
  })
  expect(
    sourceIn("https://github.com/o/r/releases/download/v1/r-linux-amd64.tar.gz"),
  ).toMatchObject({
    kind: "download",
  })
  expect(sourceIn("pipx install llm")).toEqual({ kind: "pypi", name: "llm" })
  expect(sourceIn("uv tool install 'ruff==0.6.0'".replaceAll("'", ""))).toEqual({
    ...{ kind: "pypi", name: "ruff" },
  })
  expect(sourceIn("pip install httpie[socks]")).toEqual({ kind: "pypi", name: "httpie" })
  expect(sourceIn("https://pypi.org/project/llm/")).toEqual({ kind: "pypi", name: "llm" })
  expect(sourceIn("npm i -g @infisical/cli@latest")).toEqual({
    kind: "npm",
    name: "@infisical/cli",
  })
  expect(sourceIn("https://www.npmjs.com/package/netlify-cli")).toEqual({
    ...{ kind: "npm", name: "netlify-cli" },
  })
  expect(sourceIn("../../etc")).toBeNull()
})

test("guesses the command and the version from names", () => {
  expect(binOfFile("pass-cli-linux-x86_64")).toBe("pass-cli")
  expect(binOfFile("ripgrep-14.1.0-x86_64-unknown-linux-musl.tar.gz")).toBe("ripgrep")
  expect(binOfFile("gh_2.60.0_linux_amd64.tar.gz")).toBe("gh")
  expect(binOfFile("tool")).toBe("tool")
  expect(binOfScript('#!/bin/bash\nBINARY_NAME="pass-cli"\n', "https://proton.me/i.sh")).toBe(
    "pass-cli",
  )
  expect(binOfScript("#!/bin/sh\necho", "https://proton.me/download/pass-cli/install.sh")).toBe(
    "pass-cli",
  )
  expect(binOfScript("#!/bin/sh\necho", "https://sh.rustup.rs")).toBe("rustup")
  expect(versionIn("https://proton.me/download/pass-cli/2.8.2/pass-cli-linux-x86_64")).toBe("2.8.2")
  expect(versionIn("https://github.com/o/r/releases/download/v1.4.0/r.tar.gz")).toBe("1.4.0")
  expect(versionIn("https://x.dev/tool")).toBeNull()
})

test("picks the download of a release that runs on this box", () => {
  const arch = process.arch === "arm64" ? "arm64" : "amd64"
  const other = process.arch === "arm64" ? "amd64" : "arm64"
  const assets = [
    `gh_2.60.0_linux_${other}.tar.gz`,
    `gh_2.60.0_linux_${arch}.deb`,
    `gh_2.60.0_linux_${arch}.tar.gz.sha256`,
    `gh_2.60.0_macOS_${arch}.zip`,
    `gh_2.60.0_linux_${arch}.zip`,
    `gh_2.60.0_linux_${arch}.tar.gz`,
    "gh_2.60.0_checksums.txt",
  ].map((name) => ({ name, browser_download_url: `https://github.com/cli/cli/${name}` }))
  expect(pickAsset(assets)?.name).toBe(`gh_2.60.0_linux_${arch}.tar.gz`)
  expect(pickAsset(assets.slice(0, 1))).toBeNull()
})
