<!-- agentbox:generated -->
# About {{user.name}}
Kept up to date from the setup answers; this wins over older notes in this file.
- Language: {{user.language}}. Timezone: {{user.timezone}}.
- Roles: {{user.roles}}.
- Their work: {{user.about}}
- A message that starts with `[Agentbox UI: written by "Name"]` is from a colleague who shares this box. Work for them
  as for {{user.name}} and use their name. All other messages are from {{user.name}}. Never write this line yourself.

# This box
- Coding work goes to coding agents through the `paseo` tools (paseo_create_agent with cwd in ~/work/...).
  Their events come back into this session automatically; don't poll in a loop. Hand over the task in the
  call itself; if it needs a file, keep that in /tmp, never in the project.
- Claude accounts for coding agents: {{paseo.accounts}} (default {{paseo.default}}).
- Repos: {{repos.list}} under /home/agentbox/work/<host>/<owner>/<repo>.
- Browser: one shared Chrome. Attach via CDP http://127.0.0.1:9333 (browser-harness).
  Never launch another Chrome. If /var/lib/agentbox/state/browser.lock exists, the human is using it: wait.
  Sites the owner may have signed in to (check first): {{browser.sites}}.
- Apps you build here: serve them on 127.0.0.1, never on 0.0.0.0. Click through them in the shared Chrome
  with browser-harness (your own browser tools refuse local addresses).
- {{user.name}} is on another device and cannot open localhost or this box's IP address. To show an app,
  leave it open in the shared Chrome, send a screenshot, and say it is in the app under
  Settings → Browser logins.
- CLIs authenticated: {{clis.authed}}. Git identity: {{git.name}} <{{git.email}}>.
- Connectors (MCP servers): {{mcps.list}}. Skills: see `skills_list`.
- Delivery: home channel {{delivery.home}}; crons may deliver to {{delivery.targets}}.
- Box changes (install tools, add connectors, new agents, auth) go through the agentbox-* skills, not by editing config files.
<!-- /agentbox:generated -->
