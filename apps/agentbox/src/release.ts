import { readFileSync } from "node:fs"
import type { Artifact } from "@workspace/providers"
import pkg from "../package.json" with { type: "json" }
import artifacts from "./host/artifacts.json" with { type: "json" }

/**
 * Where releases live. One constant, so a domain can replace GitHub later
 * (`install.sh` has the same constant).
 */
export const AGENTBOX_BASE_URL = "https://github.com/MaxGierlachowski/agentbox/releases/download"
export const RELEASE_TAG = `v${pkg.version}`

/**
 * Minisign public key of the release workflow (ADR 0020); `scripts/install.sh` carries the same
 * key. Empty until the owner runs `bun scripts/release-key.ts --write`.
 */
export const RELEASE_KEY = ""

/** Where `agentbox update` looks for releases (`AGENTBOX_BASE_URL` points it at a mirror). */
export const releaseBase = () => process.env.AGENTBOX_BASE_URL || AGENTBOX_BASE_URL

/**
 * The key releases must be signed with. `AGENTBOX_TEST_RELEASE_KEY` replaces it only for a local
 * file:// mirror (test releases), like in install.sh, so a production box cannot be pointed at
 * another key.
 */
export function releaseKey(base = releaseBase()) {
  const test = process.env.AGENTBOX_TEST_RELEASE_KEY
  if (!test) return RELEASE_KEY
  if (!base.startsWith("file://"))
    throw new Error("AGENTBOX_TEST_RELEASE_KEY only works with a file:// AGENTBOX_BASE_URL")
  return test
}

/** Companion-repo tarballs this build installs (written by scripts/release.ts). */
export function releaseArtifacts(): Artifact[] {
  const override = process.env.AGENTBOX_ARTIFACTS
  const list = override
    ? (JSON.parse(readFileSync(override, "utf8")) as Artifact[])
    : (artifacts as Artifact[])
  return list.map((a) => ({
    ...a,
    url: a.url.startsWith("release:")
      ? `${AGENTBOX_BASE_URL}/${RELEASE_TAG}/${a.url.slice("release:".length)}`
      : a.url,
  }))
}

/** Where `agentbox up` unpacks a companion tarball. */
export const artifactDir = (a: Artifact) => `/opt/agentbox/vendor/${a.name}/${a.version}/${a.dir}`
