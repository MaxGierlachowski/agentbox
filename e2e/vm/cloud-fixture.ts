// A stand-in control plane for the pre-claimed box job in .github/workflows/e2e-install.yml.
//
//   bun e2e/vm/cloud-fixture.ts init <dir>    keys, cloud.toml, claim.jwt, callback.token, edge.id
//   bun e2e/vm/cloud-fixture.ts edge <dir>    prints a fresh edge identity for the owner
//   bun e2e/vm/cloud-fixture.ts serve <dir>   callback endpoint on 127.0.0.1:9999, appends each
//                                             authorized report to <dir>/reports.jsonl
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  BoxReport,
  generateKeyPair,
  issueClaimToken,
  issueEdgeIdentity,
  renderCloudToml,
} from "@workspace/box-cloud"

const [cmd, dir] = process.argv.slice(2)
if (!cmd || !dir) throw new Error("usage: cloud-fixture.ts init|edge|serve <dir>")
const BOX_ID = "box_e2e"
const USER = { boxId: BOX_ID, userId: "usr_e2e", email: "owner@example.org" }
const PORT = 9999
const file = (name: string) => join(dir, name)
const hex = (bytes: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex")

if (cmd === "init") {
  const claim = await generateKeyPair()
  const edge = await generateKeyPair()
  const edgeId = hex(32) // no real edge runs; the box only needs its endpoint id
  writeFileSync(file("edge.key"), edge.privateKey)
  writeFileSync(file("edge.id"), edgeId)
  writeFileSync(file("callback.token"), hex(32))
  writeFileSync(
    file("claim.jwt"),
    await issueClaimToken({ ...USER, jti: hex(16), privateKey: claim.privateKey }),
  )
  writeFileSync(
    file("cloud.toml"),
    renderCloudToml({
      cloud: { enabled: true, box_id: BOX_ID, claim_public_keys: [claim.publicKey] },
      edge: { endpoint_id: edgeId, public_keys: [edge.publicKey] },
      callback: { url: `http://127.0.0.1:${PORT}/api/box/callback` },
    }),
  )
} else if (cmd === "edge") {
  const privateKey = readFileSync(file("edge.key"), "utf8")
  console.log(await issueEdgeIdentity({ ...USER, privateKey }))
} else if (cmd === "serve") {
  const token = readFileSync(file("callback.token"), "utf8").trim()
  Bun.serve({
    hostname: "127.0.0.1",
    port: PORT,
    async fetch(req) {
      if (req.headers.get("authorization") !== `Bearer ${token}`)
        return new Response("unauthorized", { status: 401 })
      const report = BoxReport.parse(await req.json())
      appendFileSync(file("reports.jsonl"), `${JSON.stringify(report)}\n`)
      return new Response(null, { status: 204 })
    },
  })
  console.log(`fake control plane on :${PORT}`)
} else {
  throw new Error(`unknown command ${cmd}`)
}
