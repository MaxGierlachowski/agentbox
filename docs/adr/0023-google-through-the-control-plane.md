# 0023 – Google for hosted boxes through the control plane

- Status: accepted
- Date: 2026-12-27

## Context

Google's MCP servers for Gmail, Calendar and Drive let in only apps registered with Google beforehand. No
customer should have to register one. The app's secret must not lie on a box, and Google allows no
address per box to come back to.

## Decision

- Agentbox has one app at Google per environment. Its secret exists only in the Cloud Worker
  (`GOOGLE_CLIENT_SECRET`, with the variable `GOOGLE_CLIENT_ID`). Without both, everything here is off and
  the boxes ask for the owner's own client, as self-hosted boxes always do.
- The box starts a consent with a PKCE challenge. The owner confirms it on a page of the panel, goes to
  Google and comes back to the Worker. The Worker keeps only Google's code, for at most 10 minutes; the
  box exchanges it with its verifier, once. Tokens pass through the Worker and are neither stored nor
  logged. A fresh token takes the same way, because it needs the secret.
- Only the owner of the box can confirm, and only the very sign in that went to Google can come back.
  Otherwise a link sent to somebody else could connect their mailbox to the sender's box.
- Every service is asked for on its own. All scopes of a service are needed.
- Every call that Google does not mark as reading waits for the owner's yes, for Ace and the coding
  agents alike and at every level of autonomy. The box's relay holds it, so no agent setting can skip
  it. A yes counts once, for exactly the values the owner saw.

## Consequences

- Production stays without the app until Google has verified it. In test it takes only listed people, and
  their sign in ends after 7 days.
- Agents run as the same Linux user as the box's service. The confirmation stops an agent that is talked
  into something through the connection, not one that searches the box for its secrets.
- Google takes back all permissions of an account at once. The box therefore revokes only when the last
  Google service is signed out.
