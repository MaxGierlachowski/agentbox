---
name: agentbox-ssh
description: Create the box's SSH key for git servers that need one. Use when git over SSH fails with "Permission denied (publickey)" or when the user asks for an SSH key. Not needed for GitHub or GitLab repos, which use the sign-in.
license: MIT
compatibility: Runs on an Agentbox host. Needs the `agentbox` CLI on PATH.
metadata:
  author: agentbox
  version: "1.0"
---

# SSH key

GitHub and GitLab repos clone and push over HTTPS with the `gh` or `glab` sign-in
(`agentbox-auth-cli`). Only set up a key when the user wants SSH or uses another git server.

Call the API with `agentbox api <procedure> --json '<json input>'`.

## Steps

1. **Check.** `ssh.status {}` shows whether a key exists, its public key and fingerprint, and on
   which hosts it is registered.
2. **Create** only if there is no key: `ssh.generate {}` (ed25519, owned by the agentbox user).
   Never overwrite or delete an existing key, and never read, print or copy the private key.
   If the user wants to rotate a key, explain that this is done under Settings → Code and projects in the app.
3. **Register.** For each host the user works with:
   - GitHub: show the public key and ask the user to add it at
     https://github.com/settings/ssh/new
   - `ssh.register {"host": "gitlab.com"}` (needs `glab` signed in)

   If the CLI is not signed in, run the `agentbox-auth-cli` skill first. For other
   servers, show the public key from `ssh.status` and tell the user to add it there.
4. **Verify.** Call `ssh.status {}` again, then test the connection:

   ```bash
   ssh -T -o StrictHostKeyChecking=accept-new git@github.com   # or git@gitlab.com
   ```

   GitHub answers "Hi <user>! You've successfully authenticated" (exit code 1 is normal there);
   GitLab answers "Welcome to GitLab, @<user>!".

## Rules

- Only the public key may be shown or shared.
- Do not add keys to other hosts or accounts than the user asked for.
