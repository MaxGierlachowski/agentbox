// `cloud keys`: fresh key material for infra/README.md step 4. Prints to stdout only, once.
import { generateKeyPair } from "@workspace/box-cloud"
import { createIrohFetch } from "iroh-fetch"
import { newIrohKey } from "./edge/iroh-key"

export async function keysText() {
  const claim = await generateKeyPair()
  const edge = await generateKeyPair()
  const iroh = newIrohKey()
  return [
    "# Secrets: put each into SSM (/agentbox/<env>/<name>) and nowhere else.",
    `claim-signing-key  ${claim.privateKey}`,
    `edge-signing-key   ${edge.privateKey}`,
    `edge-iroh-key      ${iroh.secretKey}`,
    "",
    "# Public: `tofu apply -var edge_endpoint_id=…` (the boxes trust this iroh endpoint).",
    `edge_endpoint_id   ${iroh.endpointId}`,
    "# Public keys, for reference: the worker derives them and writes them into each box's cloud.toml.",
    `claim public key   ${claim.publicKey}`,
    `edge public key    ${edge.publicKey}`,
    "",
  ].join("\n")
}

/**
 * Loads iroh-fetch the way the edge does (in the binary: the embedded native addon) and checks
 * that it derives the same endpoint id. Run in the image: `docker run <image> keys`.
 */
export async function checkIroh() {
  const { secretKey, endpointId } = newIrohKey()
  const iroh = await createIrohFetch({
    endpointId: "0".repeat(64),
    secretKey,
    connect: false,
    cookies: false,
  })
  try {
    if (iroh.endpointId !== endpointId) throw new Error("iroh derives another endpoint id")
    return `# checked: iroh-fetch loads (${iroh.engine} engine) and agrees on endpoint ids\n`
  } finally {
    await iroh.close()
  }
}
