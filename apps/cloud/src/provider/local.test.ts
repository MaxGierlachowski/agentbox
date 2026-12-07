import { expect, test } from "bun:test"
import { renderUserData } from "@workspace/box-cloud"
import { userDataScript } from "./local"

test("user data becomes a script that writes the files and runs the command", () => {
  const script = userDataScript(
    renderUserData({
      config: {
        cloud: { enabled: true, box_id: "box_1", claim_public_keys: ["k"] },
        edge: { endpoint_id: "edge", public_keys: ["e"] },
        callback: { url: "http://127.0.0.1:9080/api/box/callback" },
      },
      claimToken: "claim.jwt.it's",
      callbackToken: "cb",
    }),
  )
  expect(script.indexOf("umask 077")).toBeLessThan(script.indexOf("claim.jwt"))
  expect(script).toContain("umask 022\n'sh' '-c'")
  expect(script).toContain(`printf %s 'claim.jwt.it'\\''s\n' > '/run/agentbox/claim.jwt'`)
  expect(script).toContain("chmod 0644 '/etc/agentbox/cloud.toml'")
  expect(script).toContain("'sh' '-c' 'agentbox up --claim-token /run/agentbox/claim.jwt")
})
