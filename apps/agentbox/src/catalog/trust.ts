import { createHash } from "node:crypto"
import type { CatalogItem } from "@workspace/contract"

/** Stands for exactly what `item` would put on the box. */
export function acceptCode(item: CatalogItem) {
  const { id, install, requires } = item
  const env = item.env.map((v) => v.name)
  return createHash("sha256")
    .update(JSON.stringify([id, install, env, requires]))
    .digest("hex")
}

export const isCommunity = ({ source }: CatalogItem) =>
  !source.includes("curated") &&
  source.some((s) => ["mcp-registry", "skills-sh", "git", "npm", "pypi", "web"].includes(s))

export const trustOf = (item: CatalogItem) =>
  item.source.includes("own") ? "own" : isCommunity(item) ? "community" : "verified"

export function publisherOfItem({ publisher, homepage }: CatalogItem) {
  const site = homepage ? new URL(homepage).hostname.replace(/^(www|docs|developers)\./, "") : null
  return publisher ?? site
}

/** What the item runs or reads, in one line. */
export function runsOf({ install }: CatalogItem) {
  if ("cli" in install) {
    const { cli } = install
    if ("plan" in cli) return null
    return "npm" in cli ? cli.npm : "pypi" in cli ? cli.pypi : "url" in cli ? cli.url : cli.script
  }
  if ("skill" in install) {
    const { repo, path } = install.skill
    return repo ? `${repo.replace(/\.git$/, "")}/${path}` : null
  }
  const { mcp } = install
  return mcp.transport === "http" ? mcp.url : [mcp.command, ...mcp.args].join(" ")
}
