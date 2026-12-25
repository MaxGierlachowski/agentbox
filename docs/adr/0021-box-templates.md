# 0021 – Templates for new boxes

- Status: accepted
- Date: 2026-12-25

## Context

A new box asks its owner what it is for. Companies that order several boxes answer the same questions
again and again, and people who come for one job (finance, support) want a box that already knows it.

## Decision

- A template is a name, a description, up to three roles, instructions for Ace, up to three
  extra assistants (name and job), up to three routines (a task with a weekday rule and a time) and
  a first task. Routines start when the owner finishes the setup; ready made templates have none,
  because every run costs the owner's AI account. A template
  never contains secrets, accounts or files. The roles pick the tools from the catalog of the box.
- Six ready made templates live in code (`packages/cloud-contract/src/ready-templates.ts`), own ones
  in the table `templates` and belong to the team (ADR 0020). Admins change them, everybody sees them.
- An order stores a copy in `boxes.template`. The box gets it once, in `cloud.toml`
  (`docs/cloud-box.md`), as a start for its setup.
- `/new?template=<id>` opens the order form with a template, so a landing page can link to it.

## Consequences

- Changing or deleting a template never changes a running box.
- Boxes with a release before rc.10 ignore the template.
- Turning a running box into a template and moving files or connected accounts are not part of this.

## Using a template on a running box

"Copy for a running box" copies a message for Ace. Ace applies it with the skill `agentbox-onboard`,
after one yes from the owner and without removing anything. The control plane gets no way to change a
running box, and a link that carries instructions into a box does not exist.

## Sharing with other teams

"Copy link" puts the whole template into the fragment of `/templates#draft=<base64url JSON>`. Whoever
opens it signs in, reads it in the editor with a note that it came with a link, and saves an own copy.
There is no public list and nothing to revoke: changing the template later does not change the link.

## Saving a running box as a template

Settings on a hosted box links to the panel's template editor with the box's kinds of work, the
"Your purpose" section of Ace's instructions, its extra assistants, its active routines (those with a
schedule a template knows) and the first task. They travel in the URL fragment
(`/templates#draft=<base64url JSON>`), which browsers do not send to a server. The owner sees and
edits everything before it is saved, so the box still reports no content to the control plane.
