import { useDeferredValue, useState } from 'react';
import { AnimatePresence, Empty, Input, Segmented, Skeleton, TabPanel, Tabs, type Tier } from '@pah/ui';
import { Inbox, Search } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { useRouter } from '../router.tsx';
import { ApprovalRow, ApprovalSheet, Load } from '../components.tsx';
import { useApprovals, type Approval } from '../data/index.ts';

type TabId = 'waiting' | 'decided' | 'all';
export default function Approvals() {
  const { search, go } = useRouter();
  const tab = (search.get('tab') as TabId) ?? 'waiting';
  const [q, setQ] = useState('');
  const [tier, setTier] = useState<'any' | Tier>('any');
  const dq = useDeferredValue(q);
  const approvals = useApprovals({ status: tab, q: dq || undefined, tier: tier === 'any' ? undefined : tier });
  const list = approvals.data;
  const { data: waiting } = useApprovals({ status: 'waiting' });
  const [open, setOpen] = useState<Approval | null>(null);

  return (
    <div className="page">
      <PageHeader title="Approvals" lead="Everything your agents asked to do. Answer on WhatsApp, on a call, or right here. Nothing runs without your yes." />
      <Tabs label="Approval filter" value={tab} onChange={(v) => go(`/app/approvals?tab=${v}`, { replace: true })}
          items={[{ value: 'waiting', label: `Waiting${waiting?.length ? ` (${waiting.length})` : ''}` }, { value: 'decided', label: 'Decided' }, { value: 'all', label: 'All' }]}>
        <div className="row toolbar-right" style={{ margin: '16px 0' }}>
          <div className="input-group" style={{ minWidth: 220 }}><Search size={16} aria-hidden="true" color="var(--ink-3)" /><Input type="search" placeholder="Search requests" aria-label="Search approvals" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <Segmented label="Risk level" value={tier} onChange={setTier} options={[{ value: 'any', label: 'Any risk' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]} />
        </div>
        <TabPanel value={tab}>
      <Load q={approvals} what="your requests" skeleton={<><Skeleton h={68} /><Skeleton h={68} /><Skeleton h={68} /></>}>{(list) => list.length ? <ul className="ap-list" aria-label={`${tab} approvals`}><AnimatePresence initial={false}>{list.map((a) => <ApprovalRow key={a.id} a={a} onOpen={setOpen} />)}</AnimatePresence></ul>
        : <Empty icon={<Inbox size={26} aria-hidden="true" />} title={q ? 'No matches' : tab === 'waiting' ? 'Nothing waiting' : 'No decisions yet'}>{q ? 'Try a different search or risk level.' : 'When something needs your yes, it shows up here and on your WhatsApp.'}</Empty>}</Load>
        </TabPanel>
      </Tabs>
      <p className="sr-only" aria-live="polite">{list ? `${list.length} approvals shown` : ''}</p>
      <ApprovalSheet a={open} onClose={() => setOpen(null)} />
    </div>
  );
}
