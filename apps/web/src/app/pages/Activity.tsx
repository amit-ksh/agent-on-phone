import { useEffect, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Card, Empty, Segmented, Skeleton } from '@pah/ui';
import { useState } from 'react';
import { PageHeader } from '../Shell.tsx';
import { EVENT_ICON, Load, LoadError } from '../components.tsx';
import { useActivity, type EventKind } from '../data/index.ts';
import { timeAgo } from '../util.ts';

/** Full history: pages load as you scroll, and only visible rows are rendered (fast with thousands of events). */
export default function ActivityPage() {
  const [kind, setKind] = useState<'all' | EventKind>('all');
  const q = useActivity(kind === 'all' ? undefined : kind);
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const parent = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: q.hasNextPage ? rows.length + 1 : rows.length, getScrollElement: () => parent.current, estimateSize: () => 64, overscan: 8 });
  const items = v.getVirtualItems();
  const last = items[items.length - 1];
  useEffect(() => { if (last && last.index >= rows.length - 1 && q.hasNextPage && !q.isFetchingNextPage && !q.isFetchNextPageError) void q.fetchNextPage(); }, [last, rows.length, q]);

  return (
    <div className="page">
      <PageHeader title="Activity" lead="Every request, call, decision and result, newest first. This is your audit trail; it can't be edited." />
      <div className="toolbar">
        <Segmented label="Event type" value={kind} onChange={setKind} options={[{ value: 'all', label: 'All' }, { value: 'call', label: 'Calls' }, { value: 'executed', label: 'Done' }, { value: 'failed', label: 'Failed' }, { value: 'app', label: 'Apps' }]} />
        {q.data && <span className="caption">{rows.length} loaded{q.hasNextPage ? ' · more as you scroll' : ''}</span>}
      </div>
      <Card flush>
        <Load q={q} what="your activity" skeleton={<div className="stack" style={{ padding: 16 }}>{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={44} />)}</div>}>{() => rows.length === 0 ? <Empty title="Nothing here yet">Requests, calls and results show up here as they happen.</Empty> : (
          <div ref={parent} className="vlist" tabIndex={0} role="feed" aria-busy={q.isFetchingNextPage} aria-label="Activity history">
            <div style={{ height: v.getTotalSize(), position: 'relative' }}>
              {items.map((it) => {
                const e = rows[it.index];
                return (
                  <div key={it.key} className="vrow" style={{ transform: `translateY(${it.start}px)`, height: it.size }} role="article" aria-posinset={it.index + 1} aria-setsize={-1}>
                    {e ? <>
                      <span className={`node ${EVENT_ICON[e.kind].tone ?? ''}`} aria-hidden="true">{EVENT_ICON[e.kind].icon}</span>
                      <div style={{ minWidth: 0 }}><div className="what">{e.title}</div><div className="caption">{[e.detail, e.agent].filter(Boolean).join(' · ')}</div></div>
                      <time className="when" dateTime={e.at} title={new Date(e.at).toLocaleString()}>{timeAgo(e.at)}</time>
                    </> : <Skeleton h={36} />}
                  </div>
                );
              })}
            </div>
          </div>
        )}</Load>
        {q.isFetchNextPageError && <LoadError what="more activity" error={q.error} retrying={q.isFetchingNextPage} onRetry={() => void q.fetchNextPage()} />}
      </Card>
    </div>
  );
}
