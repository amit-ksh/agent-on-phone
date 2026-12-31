# Agent-O-Phone for coding agents

Asks for your yes on WhatsApp, on a call or in the dashboard before something hard to undo. No dependencies, Node 20+.

1. Dashboard → Agents & keys → New agent → "Coding agent or API". Copy the key.
2. Set `AGENT_O_PHONE_API_KEY` to it (and `AGENT_O_PHONE_URL` if Agent-O-Phone isn't on `http://localhost:8080`).

```sh
agent-o-phone ask "Deploy the site to production"   # exit code 0 = yes, 1 = no, 2 = no answer
agent-o-phone run -- git push --force               # runs only after a yes
```

(`agent-o-phone` is `node packages/cli/agent-o-phone.mjs`.)

## Claude Code

In `.claude/settings.json`:

```json
{ "hooks": { "PreToolUse": [{ "matcher": "Bash|PowerShell", "hooks": [{ "type": "command", "timeout": 600, "command": "node /path/to/agent-o-phone/packages/cli/agent-o-phone.mjs hook" }] }] } }
```

Force-pushes, deletes, deploys, publishing, live infrastructure and database drops then wait for you; everything else runs as usual.
The hook matches common commands. It is a seat belt, not a sandbox: it can't catch every way to write a dangerous command.
If Agent-O-Phone can't be reached, Claude Code's own permission prompt appears instead.
