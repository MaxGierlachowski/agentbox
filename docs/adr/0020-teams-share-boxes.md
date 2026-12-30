# 0020 – Teams share boxes in Agentbox Cloud

- Status: accepted
- Date: 2026-12-25

## Context

Companies want several people to manage and open the same boxes. A box itself knows exactly one
owner (ADR 0016), and all access to a hosted box goes through the edge.

## Decision

- A `customers` row is a team. Its owner is `customers.user_id`; everybody else is in `team_members`
  as `admin` (creates boxes, billing, invites) or `member` (opens, starts and stops boxes).
- An invitation is bound to an email address and valid for 14 days. There is no secret link: only a
  signed in user whose verified email matches can accept it.
- The active team is stored in the session (`sessions.team_id`). A user can own one team and belong
  to others.
- The box keeps its single owner. An open ticket names the owner as `sub` and the person as `member`.
  The edge asks `GET /api/edge/access` once a minute whether that person may still open the box; if
  the control plane does not answer, the last answer counts.
- People are free, up to 10 per team besides the owner. The box is what costs money.

## Consequences

- Whoever uses a box has full access to it, its files and the accounts connected on it. The panel says
  so where people are invited; separate things belong on separate boxes.
- A new box is only for the admins until one of them shares it with the whole team or with some
  members (`boxes.access`; changed 2026-12-28, boxes from before stay open to the team). The others do
  not see it, and the edge closes it for them within a minute. Admins use every box.
- A box cannot tell people apart, so its history shows only the owner. The audit log of the control
  plane records who opened it; admins see the entries of their team under "Activity".
- Removing somebody ends their access through the edge within a minute. The edge names
  the member in its identity token, so the box remembers who paired a device. The box sends these
  members with its report, at least every 5 minutes; the answer lists who may no longer use the box
  (`gone`), and the box removes their devices. Boxes before 0.1.0-rc.11 do not do this, and devices
  paired before the update belong to the owner: remove those on the box under Devices.
- Since 2026-12-30 a box that reports `members_in_box` has rights per person (ADR 0025). The answer then
  holds `people`, everybody who may use it with name, address and role; who is missing leaves the box. The
  edge's identity token also names the member's role, address and when they opened the box, so they can work
  before the next report. Without a valid list the box changes nothing. Rights set on the box stay there,
  and the control plane never learns of people who are only on the box.
- The Worker, its migration `0006_teams.sql` and the edge have to be deployed together.
