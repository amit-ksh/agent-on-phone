import { useState } from 'react';
import { Badge, Button, Card, Dialog, DialogClose, Empty, Field, Input, Menu, Segmented, Skeleton, Stagger, StaggerItem, Switch, toast } from '@pah/ui';
import { Bot, Copy, KeyRound, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { Load } from '../components.tsx';
import { data, keys, useAction, useAgents, type Agent } from '../data/index.ts';
import { timeAgo } from '../util.ts';

const MCP = (key: string) => `{
  "mcpServers": {
    "phone-a-human": {
      "url": "${location.origin}/mcp",
      "headers": { "Authorization": "Bearer ${key}" }
    }
  }
}`;

const HOOK = `{
  "hooks": {
    "PreToolUse": [{
      "matcher": "Bash|PowerShell",
      "hooks": [{ "type": "command", "timeout": 600,
        "command": "node /path/to/kerr/packages/cli/kerr.mjs hook" }]
    }]
  }
}`;

export default function Agents() {
  const agentsQ = useAgents();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Agent['kind']>('mcp');
  const [created, setCreated] = useState<{ agent: Agent; key: string } | null>(null);
  const [revoking, setRevoking] = useState<Agent | null>(null);
  const create = useAction((n: string, k: Agent['kind']) => data.createAgent(n, k), [keys.agents]);
  const update = useAction((id: string, p: Partial<Agent>) => data.updateAgent(id, p), [keys.agents]);
  const revoke = useAction((id: string) => data.revokeAgent(id), [keys.agents], () => 'Key revoked. That agent can no longer ask.');
  const copy = (t: string, what: string) => { void navigator.clipboard?.writeText(t); toast(`${what} copied`); };

  return (
    <div className="page">
      <PageHeader title="Agents & keys" lead="Each agent gets its own key and limits. Pause one without touching the rest."
        actions={<Button variant="primary" onClick={() => { setName(''); setCreating(true); }}><Plus /> New agent</Button>} />
      <Load q={agentsQ} what="your agents" skeleton={<div className="grid"><Skeleton h={180} /><Skeleton h={180} /></div>}>{(agents) => agents.length ? (
        <Stagger className="grid" inView={false}>
          {agents.map((a) => (
            <StaggerItem key={a.id}>
              <Card className="agent-card" hover>
                <div className="row-between">
                  <div className="row" style={{ ['--gap' as string]: '10px' }}><span className="app-mark"><Bot size={18} aria-hidden="true" /></span><div><p className="h4">{a.name}</p><p className="caption">{a.kind === 'mcp' ? 'MCP' : 'REST API'} · last used {a.lastUsed ? timeAgo(a.lastUsed) : 'never'}</p></div></div>
                  <Menu label={`${a.name} options`} trigger={<Button icon size="sm" variant="ghost" aria-label={`${a.name} options`}><MoreHorizontal /></Button>} items={[
                    { label: 'Copy key prefix', icon: <Copy />, onSelect: () => copy(a.keyPrefix, 'Key prefix') },
                    { separator: true, label: '' },
                    { label: 'Revoke key', icon: <Trash2 />, danger: true, onSelect: () => setRevoking(a) },
                  ]} />
                </div>
                <dl className="kv">
                  <dt>Key</dt><dd className="mono">{a.keyPrefix}••••</dd>
                  <dt>Apps</dt><dd>{a.allowedApps === 'all' ? 'All connected apps' : a.allowedApps.join(', ')}</dd>
                  <dt>Last 7 days</dt><dd>{a.approvals7d} approval requests</dd>
                </dl>
                <Switch label={a.paused ? 'Paused' : 'Active'} description={a.paused ? 'Requests from this agent are refused.' : 'Can ask you for approvals.'} checked={!a.paused} onCheckedChange={(on) => update.mutate([a.id, { paused: !on }])} />
              </Card>
            </StaggerItem>
          ))}
        </Stagger>
      ) : <Empty icon={<Bot size={26} aria-hidden="true" />} title="No agents yet" action={<Button size="sm" variant="primary" onClick={() => { setName(''); setCreating(true); }}><Plus /> New agent</Button>}>Create a key so Claude, Cursor or your own agent can ask for your yes.</Empty>}</Load>

      <Dialog open={creating} onOpenChange={setCreating} title="New agent" description="You'll see the key once. Store it in the agent's settings.">
        <form className="stack" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; const r = await create.mutateAsync([name.trim(), kind]).catch(() => null); if (!r) return; setCreating(false); setCreated(r); }}>
          <Field label="Name" hint="Shown on calls: &quot;Your research agent wants to…&quot;"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Research agent" required autoFocus /></Field>
          <div className="stack" style={{ ['--gap' as string]: '6px' }}><span className="label">Connects through</span><Segmented label="Connection type" value={kind} onChange={setKind} options={[{ value: 'mcp', label: 'MCP (Claude, Cursor)' }, { value: 'rest', label: 'Coding agent or API' }]} /></div>
          <div className="row" style={{ justifyContent: 'flex-end' }}><DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose><Button variant="primary" type="submit" loading={create.isPending}><KeyRound /> Create key</Button></div>
        </form>
      </Dialog>

      <Dialog open={!!created} onOpenChange={(o) => !o && setCreated(null)} title={`Key for ${created?.agent.name ?? ''}`} description="Copy it now. For your safety we won't show it again."
        actions={<DialogClose asChild><Button variant="primary">Done</Button></DialogClose>}>
        {created && <>
          <div className="input-group"><Input readOnly value={created.key} aria-label="API key" className="mono" onFocus={(e) => e.currentTarget.select()} /><Button size="sm" variant="ghost" onClick={() => copy(created.key, 'Key')}><Copy /> Copy</Button></div>
          {created.agent.kind === 'mcp' && <>
            <div className="row-between"><span className="label">MCP config</span><Button size="sm" variant="ghost" onClick={() => copy(MCP(created.key), 'MCP config')}><Copy /> Copy</Button></div>
            <pre className="code" style={{ margin: 0 }}>{MCP(created.key)}</pre>
          </>}
          {created.agent.kind === 'rest' && <>
            <div className="row-between"><span className="label">For Claude Code: ask before risky commands</span><Button size="sm" variant="ghost" onClick={() => copy(HOOK, 'Hook')}><Copy /> Copy</Button></div>
            <p className="caption">Put this in .claude/settings.json and set KERR_API_KEY to the key above. Force-pushes, deploys and deletes then wait for your yes.</p>
            <pre className="code" style={{ margin: 0 }}>{HOOK}</pre>
          </>}
          <Badge tone="warn">Shown once</Badge>
        </>}
      </Dialog>

      <Dialog open={!!revoking} onOpenChange={(o) => !o && setRevoking(null)} title={`Revoke ${revoking?.name ?? ''}'s key?`} description="The agent stops working right away. Waiting requests from it are cancelled."
        actions={<><DialogClose asChild><Button variant="secondary">Keep</Button></DialogClose><Button variant="danger" onClick={() => { if (revoking) revoke.mutate([revoking.id]); setRevoking(null); }}><Trash2 /> Revoke key</Button></>} />
    </div>
  );
}
