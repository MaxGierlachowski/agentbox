import type { CatalogItem, CliInstall, FoundProgram } from "@workspace/contract"
import { shortHash } from "../catalog/skill-repos"
import { download, elfMismatch, kindOf } from "./files"

/**
 * Where a program comes from, read from what its instructions say. Nothing of it runs here: downloads and
 * scripts are only fetched to take their checksum, which the owner then confirms.
 */
export type Source =
  | { kind: "npm"; name: string }
  | { kind: "pypi"; name: string }
  | { kind: "github"; owner: string; repo: string; tag: string | null }
  | { kind: "download"; url: string }
  | { kind: "script"; url: string; shell: "bash" | "sh" }

const NPM_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i
const PYPI_NAME = /^[a-z0-9]([\w.-]*[a-z0-9])?$/i
const MAX_SCRIPT = 1024 * 1024
const MAX_DOWNLOAD = 500 * 1024 * 1024

/** The package in "npm install -g @scope/name", an npm address or a plain name. */
export function packageIn(text: string) {
  const words = text
    .replace(/https:\/\/(www\.)?npmjs\.com\/package\//, "")
    .split(/\s+/)
    .filter((w) => w && !w.startsWith("-"))
  const isTool = /^(sudo|npm|npx|pnpm|yarn|bun|bunx|install|i|add|global|dlx|exec)$/
  const name = words.find((w) => !isTool.test(w))?.replace(/(?<=.)@[^/]*$/, "")
  return name && NPM_NAME.test(name) ? name : null
}

/** What the owner pasted, as a source; null when it is none of them. */
export function sourceIn(text: string): Source | null {
  const urls = [...text.matchAll(/https:\/\/[^\s'"|;)<>`]+/g)].map(([u]) => u)
  const url = urls[0]
  const piped =
    /\|\s*(sudo\s+(-\S+\s+)*)?(env\s+)?([A-Z_]+=\S*\s+)*(\/(usr\/)?bin\/)?(bash|sh|zsh)\b/
  const inline = /\b(bash|sh)\s+(-c\s+)?["']?\s*(\$\(|<\()\s*(curl|wget)\b/
  if (url && (piped.test(text) || inline.test(text))) {
    const shell = /\b(bash|zsh)\b/.test(text.match(piped)?.[0] ?? text.match(inline)?.[0] ?? "")
    return { kind: "script", url, shell: shell ? "bash" : "sh" }
  }
  if (url) {
    const { host, pathname } = new URL(url)
    const parts = pathname.split("/").filter(Boolean)
    if (/(^|\.)npmjs\.com$/.test(host)) {
      const name = packageIn(url)
      return name ? { kind: "npm", name } : null
    }
    if (/(^|\.)pypi\.org$/.test(host) && parts[0] === "project" && parts[1])
      return PYPI_NAME.test(parts[1]) ? { kind: "pypi", name: parts[1] } : null
    const [owner, repo, page, kind, tag] = parts
    if (
      host === "github.com" &&
      owner &&
      repo &&
      (!page || (page === "releases" && kind !== "download"))
    )
      return { kind: "github", owner, repo, tag: kind === "tag" ? (tag ?? null) : null }
    return { kind: "download", url }
  }
  const words = text.trim().split(/\s+/)
  if (/^(sudo\s+)?(pip3?|pipx|uv|uvx|python3?\s+-m\s+pip)\b/.test(text.trim())) {
    const tool = /^(sudo|pip3?|pipx|uv|uvx|python3?|-m|tool|install|run)$/
    const name = words
      .filter((w) => !w.startsWith("-") && !tool.test(w))[0]
      ?.replace(/\[.*$/, "")
      .replace(/[=<>~!].*$/, "")
    return name && PYPI_NAME.test(name) ? { kind: "pypi", name } : null
  }
  const name = packageIn(text)
  return name ? { kind: "npm", name } : null
}

const PLATFORM =
  /^(v?\d[\w.]*|linux|darwin|macos|osx|windows|win|x86_64|x86-64|amd64|x64|arm64|aarch64|unknown|gnu|musl|static|bin|universal|portable)$/i

/** "pass-cli-linux-x86_64", "rg-14.1.0-x86_64-unknown-linux-musl.tar.gz" → the program's name, a guess. */
export function binOfFile(file: string) {
  const name = file.replace(/\.(tar\.gz|tgz|tar\.xz|txz|tar\.bz2|zip|gz|xz|appimage|bin|exe)$/i, "")
  const words = name.split(/[-_]/)
  const end = words.findIndex((w, i) => i > 0 && PLATFORM.test(w))
  const bin = (end < 0 ? words : words.slice(0, end)).join("-").toLowerCase()
  return /^[a-z0-9][\w.-]*$/.test(bin) ? bin : null
}

/** The program an install script puts on the box, a guess. */
export function binOfScript(script: string, url: string) {
  const named = script.match(
    /^\s*(?:readonly\s+|local\s+)?(?:BINARY_NAME|BIN_NAME|BINARY|BIN|APP_NAME|CLI_NAME|binary_name|bin_name)=["']?([a-z0-9][\w.-]*)["']?\s*$/im,
  )?.[1]
  if (named) return named.toLowerCase()
  const parts = new URL(url).pathname.split("/").filter(Boolean)
  const before = parts.slice(0, -1).reverse()
  const word = before.find(
    (p) => !/^(download|downloads|releases|latest|install|scripts?|v?\d[\w.]*)$/i.test(p),
  )
  return (word ?? new URL(url).host.split(".").at(-2) ?? "program").toLowerCase()
}

/** A version in an address, e.g. …/2.8.2/pass-cli-linux-x86_64. */
export function versionIn(url: string) {
  return (
    new URL(url).pathname.match(
      /(?:^|[/_-])v?(\d+\.\d+(?:\.\d+)?(?:-[a-z]+[\w.]*)?)(?=$|[/_.-])/i,
    )?.[1] ?? null
  )
}

const ARCH = process.arch === "arm64" ? /aarch64|arm64/i : /x86[_-]64|amd64|x64/i
const NOT_A_PROGRAM =
  /\.(sha\d*|sha\d+sum|sig|asc|pem|crt|sbom|json|txt|md|deb|rpm|apk|msi|exe|dmg|pkg|zst|7z|spdx|intoto\.jsonl)$|checksums?|sha256sums/i

/** The asset of a GitHub release for this box: Linux, this processor, an archive or a program. */
export function pickAsset(assets: { name: string; browser_download_url: string }[]) {
  const fit = assets.filter(
    (a) => /linux/i.test(a.name) && ARCH.test(a.name) && !NOT_A_PROGRAM.test(a.name),
  )
  const rank = (name: string) =>
    (/musl/i.test(name) ? 0 : 1) +
    [/\.(tar\.gz|tgz)$/, /\.tar\.xz$/, /\.zip$/, /^[^.]*$/].findIndex((r) => r.test(name)) * 2 +
    (/\.(tar\.gz|tgz|tar\.xz|zip)$|^[^.]*$/.test(name) ? 0 : 100)
  return fit.sort((a, b) => rank(a.name) - rank(b.name))[0] ?? null
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)

export const SCRIPT_WARNING =
  "An install script is not pinned. Agentbox checks that the script is still exactly this one, but not what it downloads. It runs as the box's user, who is also Ace and the coding agents: it could read or change their files. It gets no root."
export const DOWNLOAD_WARNING =
  "Agentbox installs exactly the file with this checksum. The program runs as the box's user, who is also Ace and the coding agents."

interface Found {
  install: Extract<
    CliInstall,
    { npm: string } | { pypi: string } | { url: string } | { script: string }
  >
  name: string
  summary: string
  version: string | null
  publisher: string | null
  homepage: string | null
  key: string
}

const json = async (url: string) => {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
    headers: { accept: "application/json", "user-agent": "agentbox" },
  }).catch(() => null)
  return res
}

async function npm(name: string): Promise<Found> {
  const res = await json(`https://registry.npmjs.org/${name.replace("/", "%2f")}/latest`)
  if (res?.status === 404) throw new Error(`There is no program called ${name} at npm.`)
  if (!res?.ok) throw new Error("npm does not answer right now. Try again in a minute.")
  const info = (await res.json()) as {
    version: string
    description?: string
    bin?: string | Record<string, string>
    repository?: string | { url?: string }
  }
  const short = name.split("/").at(-1) as string
  const bins = typeof info.bin === "string" ? [short] : Object.keys(info.bin ?? {})
  const bin = bins.find((b) => b === short) ?? bins[0]
  if (!bin) throw new Error(`${name} is not a program that can be started.`)
  const repo = typeof info.repository === "string" ? info.repository : info.repository?.url
  return {
    install: { npm: `${name}@${info.version}`, bin },
    ...{ name, summary: info.description || name, version: info.version, key: name },
    publisher: repo?.match(/(github|gitlab)\.com[/:][\w.-]+/)?.[0].replace(":", "/") ?? null,
    homepage: `https://www.npmjs.com/package/${name}`,
  }
}

async function pypi(name: string, command?: string): Promise<Found> {
  const res = await json(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`)
  if (res?.status === 404) throw new Error(`There is no program called ${name} at PyPI.`)
  if (!res?.ok) throw new Error("PyPI does not answer right now. Try again in a minute.")
  const { info } = (await res.json()) as {
    info: {
      name: string
      version: string
      summary?: string
      author?: string
      project_urls?: Record<string, string>
    }
  }
  const repo = Object.values(info.project_urls ?? {}).find((u) => /github\.com|gitlab\.com/.test(u))
  return {
    install: { pypi: `${info.name}==${info.version}`, bin: command ?? info.name.toLowerCase() },
    ...{
      name: info.name,
      summary: info.summary || info.name,
      version: info.version,
      key: info.name,
    },
    publisher: repo?.match(/(github|gitlab)\.com\/[\w.-]+/)?.[0] ?? info.author ?? null,
    homepage: `https://pypi.org/project/${info.name}/`,
  }
}

async function file(url: string, command?: string, version?: string | null): Promise<Found> {
  const { sha256, head } = await download(url, null, MAX_DOWNLOAD).catch((err: Error) => {
    throw new Error(
      err.message.includes("answers") ? err.message : "This address cannot be downloaded.",
    )
  })
  const kind = kindOf(head)
  if (!kind)
    throw new Error(
      "This address gives no program or archive. Paste the address of the download itself.",
    )
  const mismatch = kind === "elf" ? elfMismatch(head) : null
  if (mismatch) throw new Error(mismatch)
  const fileName = decodeURIComponent(new URL(url).pathname.split("/").at(-1) ?? "")
  const bin = command ?? binOfFile(fileName)
  if (!bin) throw new Error("Enter the name of the command this file brings.")
  const { host } = new URL(url)
  return {
    install: { url, sha256, bin },
    ...{
      name: bin,
      summary: `${fileName} from ${host}`,
      version: version ?? versionIn(url),
      key: url,
    },
    publisher: url.match(/github\.com\/[\w.-]+/)?.[0] ?? host,
    homepage: `https://${host}`,
  }
}

async function github(owner: string, repo: string, tag: string | null, command?: string) {
  const api = `https://api.github.com/repos/${owner}/${repo}/releases/${tag ? `tags/${tag}` : "latest"}`
  const res = await json(api)
  if (res?.status === 404) throw new Error(`${owner}/${repo} has no release at GitHub.`)
  if (!res?.ok) throw new Error("GitHub does not answer right now. Try again in a minute.")
  const release = (await res.json()) as {
    tag_name: string
    assets: { name: string; browser_download_url: string }[]
  }
  const asset = pickAsset(release.assets)
  if (!asset)
    throw new Error(
      `The release ${release.tag_name} has no download for this box (Linux, ${process.arch}).`,
    )
  const found = await file(
    asset.browser_download_url,
    command ?? repo.toLowerCase(),
    release.tag_name.replace(/^v/, ""),
  )
  return {
    ...found,
    name: repo,
    homepage: `https://github.com/${owner}/${repo}`,
    publisher: `github.com/${owner}`,
  }
}

async function script(url: string, shell: "bash" | "sh", command?: string): Promise<Found> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (!res?.ok) throw new Error(`${new URL(url).host} gives no install script at this address.`)
  const text = await res.text()
  if (text.length > MAX_SCRIPT) throw new Error("This install script is too big.")
  if (/^\s*</.test(text)) throw new Error("This address gives a web page, not an install script.")
  const bin = command ?? binOfScript(text, url)
  const { host } = new URL(url)
  const sha256 = new Bun.CryptoHasher("sha256").update(text).digest("hex")
  return {
    install: { script: url, sha256, bin, shell },
    ...{
      name: bin,
      summary: `Installed by the install script of ${host}`,
      version: null,
      key: url,
    },
    publisher: host,
    homepage: `https://${host}`,
  }
}

/** The catalog item of what the owner pasted, and what they see before confirming it. */
export async function look(text: string, command?: string) {
  const source = sourceIn(text)
  if (!source)
    throw new Error(
      "Enter the name of the program at npm or PyPI, its install line, or the address of its download.",
    )
  const found =
    source.kind === "npm"
      ? await npm(source.name)
      : source.kind === "pypi"
        ? await pypi(source.name, command)
        : source.kind === "github"
          ? await github(source.owner, source.repo, source.tag, command)
          : source.kind === "download"
            ? await file(source.url, command)
            : await script(source.url, source.shell, command)
  const { install } = found
  if (command && "npm" in install) install.bin = command
  const kind =
    "npm" in install ? "npm" : "pypi" in install ? "pypi" : "url" in install ? "download" : "script"
  const prefix = { npm: "n", pypi: "p", download: "d", script: "s" }[kind]
  const item: CatalogItem = {
    ...{
      id: `cli.${prefix}-${slug(found.name)}-${shortHash(found.key)}`,
      kind: "cli",
      name: found.name,
    },
    ...{ summary: found.summary.slice(0, 200), tier: "T3", licence: "unknown", roles: [], env: [] },
    source: [kind === "npm" ? "npm" : kind === "pypi" ? "pypi" : "web"],
    ...{ targets: ["hermes", "paseo"], requires: kind === "pypi" ? ["cli.uv"] : [], tags: [] },
    ...{ auth: { type: "none" }, pinned_version: kind === "script" ? null : found.version },
    install: { cli: install },
    sign_in: { start: ["login"], asks: true },
    ...(found.homepage && { homepage: found.homepage }),
    ...(found.publisher && { publisher: found.publisher }),
  }
  const shown: Omit<FoundProgram, "accept"> = {
    ...{
      id: item.id,
      name: found.name,
      summary: item.summary,
      source: kind,
      version: found.version,
    },
    ...{ command: install.bin, publisher: found.publisher, homepage: found.homepage },
    runs:
      "npm" in install
        ? install.npm
        : "pypi" in install
          ? install.pypi
          : "url" in install
            ? install.url
            : install.script,
    sha256: "sha256" in install ? install.sha256 : null,
    pinned: kind !== "script",
    warning: kind === "script" ? SCRIPT_WARNING : kind === "download" ? DOWNLOAD_WARNING : null,
  }
  return { item, shown }
}
