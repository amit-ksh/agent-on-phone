# kerr for coding agents

Asks for your yes on WhatsApp, on a call or in the dashboard before something hard to undo. No dependencies, Node 20+.

1. Dashboard → Agents & keys → New agent → "Coding agent or API". Copy the key.
2. Set `KERR_API_KEY` to it (and `KERR_URL` if kerr isn't on `http://localhost:8080`).

```sh
kerr ask "Deploy the site to production"   # exit code 0 = yes, 1 = no, 2 = no answer
kerr run -- git push --force               # runs only after a yes
```

(`kerr` is `node packages/cli/kerr.mjs`.)

## Claude Code

In `.claude/settings.json`:

```json
{ "hooks": { "PreToolUse": [{ "matcher": "Bash|PowerShell", "hooks": [{ "type": "command", "timeout": 600, "command": "node /path/to/kerr/packages/cli/kerr.mjs hook" }] }] } }
```

Force-pushes, deletes, deploys, publishing, live infrastructure and database drops then wait for you; everything else runs as usual.
The hook matches common commands. It is a seat belt, not a sandbox: it can't catch every way to write a dangerous command.
If kerr can't be reached, Claude Code's own permission prompt appears instead.
