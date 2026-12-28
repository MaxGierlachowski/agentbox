---
name: agentbox-auth-cli
description: Get a command line program of the box signed in, such as gh (GitHub), glab (GitLab), Infisical, Vercel, Netlify or Supabase, and check which ones are. Use when a task fails because a CLI is not authenticated, when the user says "log in to ...", or after installing a CLI.
license: MIT
compatibility: Runs on an Agentbox host. Needs the `agentbox` CLI on PATH.
metadata:
  author: agentbox
  version: "1.1"
---

# Sign in a CLI

The login runs inside agentbox (in a pseudo-terminal it owns), so tokens go straight into the
CLI's own credential store and never pass through this chat. Do not run a login command yourself,
and never ask the user for a token.

Call the API with `agentbox api <procedure> --json '<json input>'`.

## Every program except gh and glab

1. **Check.** `programs.list {}` lists the installed programs; `signIn.state` is `in`, `out` or
   `checking` (ask again after some seconds). `signIn: null` needs no sign in.
2. **Send the user to the app.** Tell them: "Open **Settings → Skills → Programs** and press
   **Sign in** next to <name>." The program may ask questions there that only the user can answer.
3. **Go on.** When the user is back, look at `programs.list` once more. The sign in counts for the
   whole box: you and all coding agents use it. Choosing a project of the service, such as
   `infisical init` or `vercel link`, belongs in the repository and can be done by a coding agent.

## gh and glab

1. **Check.** `clis.status {}` lists the installed CLIs and whether each is signed in (and as
   whom). If the CLI is already signed in to the right host, say so and stop.
2. **Not installed?** Install it first with the `agentbox-add-tool` skill (`cli.gh`/`cli.glab`).
3. **Start the device flow.**
   - GitHub: `clis.authStart {"cli": "gh"}`
   - GitLab.com: `clis.authStart {"cli": "glab"}`
   - Self-managed GitLab: `clis.authStart {"cli": "glab", "host": "gitlab.example.com"}`

   The result has `url` and `code`. Tell the user exactly:
   "Open <url> and enter the code **<code>**." The code expires after a few minutes.
4. **Wait.** Poll `clis.status {}` every 5 seconds for up to 15 minutes. Do not poll faster and
   do not start a second flow while one is pending. When it shows the CLI as signed in, confirm
   with the account name ("Signed in to GitHub as @name").
5. **Timeout or error.** If the code expired, start again once. If it fails twice, suggest
   Settings → Code and projects in the app and the `agentbox-doctor` skill.

## Notes

- The sign-in is also used by git: clone and push over HTTPS work right away, without an SSH key.
- GitLab device login needs GitLab 17.9 or newer. For older self-managed GitLab, the user adds a
  personal access token under Settings → Code and projects instead.
- Git identity (name and email) is taken from the GitHub profile if none is set, or set under
  Settings → Code and projects.
