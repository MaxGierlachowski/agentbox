import { afterAll, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { generateKeys, publicKeyOf, signFile, verifyFile } from "./minisign"
import { RELEASE_KEY, releaseKey } from "./release"

const keys = generateKeys()
const other = generateKeys()
const sums = Buffer.from("abc  agentbox-linux-x64\n")
const comment = "timestamp:1\tfile:SHA256SUMS\tversion:1.2.3"
const sig = signFile(sums, keys.secretKey, comment)

test("a signature verifies with its key and returns the trusted comment", () => {
  expect(publicKeyOf(keys.secretKey)).toBe(keys.publicKey)
  expect(verifyFile(sums, sig, keys.publicKey)).toBe(comment)
})

test("tampered data, another key or a changed trusted comment fail", () => {
  expect(() => verifyFile(Buffer.from("abd  agentbox-linux-x64\n"), sig, keys.publicKey)).toThrow(
    "signature does not match",
  )
  expect(() => verifyFile(sums, sig, other.publicKey)).toThrow("another key")
  const forged = sig.replace("version:1.2.3", "version:9.9.9")
  expect(() => verifyFile(sums, forged, keys.publicKey)).toThrow("trusted comment")
})

test("a key made by `minisign -G -W` (zeroed checksum) is accepted; encrypted keys are not", () => {
  const raw = Buffer.from(keys.secretKey.trim().split("\n")[1] as string, "base64")
  raw.fill(0, 126)
  expect(publicKeyOf(raw.toString("base64"))).toBe(keys.publicKey)
  raw.write("Sc", 2)
  expect(() => publicKeyOf(raw.toString("base64"))).toThrow("encrypted")
})

test("the test key needs a file:// mirror; the release key is the same in install.sh", () => {
  const install = readFileSync(join(import.meta.dir, "../../../scripts/install.sh"), "utf8")
  expect(install).toContain(`\nRELEASE_KEY="${RELEASE_KEY}"\n`)
  const saved = process.env.AGENTBOX_TEST_RELEASE_KEY
  try {
    process.env.AGENTBOX_TEST_RELEASE_KEY = keys.publicKey
    expect(releaseKey("file:///srv/rel")).toBe(keys.publicKey)
    expect(() => releaseKey("https://example.org/rel")).toThrow("file://")
    delete process.env.AGENTBOX_TEST_RELEASE_KEY
    expect(releaseKey("https://example.org/rel")).toBe(RELEASE_KEY)
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_TEST_RELEASE_KEY
    else process.env.AGENTBOX_TEST_RELEASE_KEY = saved
  }
})

// install.sh checks the same signatures with openssl (no minisign on a fresh Ubuntu).
const dir = await mkdtemp(join(tmpdir(), "minisign-sh-"))
afterAll(() => rm(dir, { recursive: true, force: true }))
const installSh = readFileSync(join(import.meta.dir, "../../../scripts/install.sh"), "utf8")
const functions = installSh.slice(
  installSh.indexOf("# ed25519_verify"),
  installSh.indexOf("\n}\n", installSh.indexOf("minisign_verify() {")) + 3,
)

async function shellVerify(data: Uint8Array, minisig: string, key: string, version: string) {
  await writeFile(join(dir, "SHA256SUMS"), data)
  await writeFile(join(dir, "SHA256SUMS.minisig"), minisig)
  const script = `set -eu\ntmp="${dir}"\n${functions}\nminisign_verify "$tmp/SHA256SUMS" "$tmp/SHA256SUMS.minisig" "$1" "$2"`
  const p = Bun.spawnSync(["sh", "-c", script, "sh", key, version])
  return p.exitCode
}

test("install.sh: valid signature passes, anything else fails", async () => {
  expect(await shellVerify(sums, sig, keys.publicKey, "1.2.3")).toBe(0)
  expect(await shellVerify(Buffer.from("x"), sig, keys.publicKey, "1.2.3")).not.toBe(0)
  expect(await shellVerify(sums, sig, other.publicKey, "1.2.3")).not.toBe(0)
  expect(await shellVerify(sums, sig, keys.publicKey, "1.2.4")).not.toBe(0)
  const forged = sig.replace("version:1.2.3", "version:1.2.4")
  expect(await shellVerify(sums, forged, keys.publicKey, "1.2.4")).not.toBe(0)
  expect(await shellVerify(sums, "garbage\n", keys.publicKey, "1.2.3")).not.toBe(0)
})
