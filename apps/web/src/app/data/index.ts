import { useEffect } from 'react';
import { QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@pah/ui';
import { mockSource } from './mock.ts';
import { httpSource } from './http.ts';
import type { DataSource, LiveEvent } from './source.ts';
import type { EventKind, Job, JobDetail, Task } from './types.ts';

export * from './types.ts';
export { SIGNED_OUT } from './http.ts';
/** Real server by default; add ?mock to the URL (or VITE_DATA=mock) for the offline demo data. */
const useMock = import.meta.env.VITE_DATA === 'mock' || new URLSearchParams(window.location.search).has('mock');
export const data: DataSource = useMock ? mockSource : httpSource;

export const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: true, retry: 1 } } });

export const keys = {
  me: ['me'] as const, stats: ['stats'] as const, approvals: (f?: object) => ['approvals', f ?? {}] as const, tasks: ['tasks'] as const,
  activity: (k?: EventKind) => ['activity', k ?? 'all'] as const, apps: ['apps'] as const, agents: ['agents'] as const, billing: ['billing'] as const, jobs: ['jobs'] as const, knows: ['knows'] as const, rules: ['rules'] as const, files: ['files'] as const, push: ['push'] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => data.me() });
export const useApprovals = (f?: Parameters<DataSource['approvals']>[0]) => useQuery({ queryKey: keys.approvals(f), queryFn: () => data.approvals(f), placeholderData: (p) => p });
export const useTasks = () => useQuery({ queryKey: keys.tasks, queryFn: () => data.tasks() });
export const useApps = () => useQuery({ queryKey: keys.apps, queryFn: () => data.apps() });
export const useAgents = () => useQuery({ queryKey: keys.agents, queryFn: () => data.agents() });
export const useJobs = () => useQuery({ queryKey: keys.jobs, queryFn: () => data.jobs() });
export const useJob = (id: string) => useQuery({ queryKey: [...keys.jobs, id], queryFn: () => data.job(id) });
export const useKnows = () => useQuery({ queryKey: keys.knows, queryFn: () => data.knows() });
export const useRules = () => useQuery({ queryKey: keys.rules, queryFn: () => data.rules() });
export const useFiles = () => useQuery({ queryKey: keys.files, queryFn: () => data.files() });
export const usePush = () => useQuery({ queryKey: keys.push, queryFn: () => data.push(), staleTime: Infinity });
export const useBilling = () => useQuery({ queryKey: keys.billing, queryFn: () => data.billing() });
export const useActivity = (kind?: EventKind) => useInfiniteQuery({
  queryKey: keys.activity(kind), queryFn: ({ pageParam }) => data.activity(pageParam, kind), initialPageParam: undefined as string | undefined, getNextPageParam: (p) => p.next,
});

/** Mutation helper: run, toast errors, refresh the given queries. */
export function useAction<A extends unknown[], R>(fn: (...a: A) => Promise<R>, invalidate: ReadonlyArray<readonly unknown[]>, ok?: (r: R) => string | void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: A) => fn(...args),
    onSuccess: (r) => { const m = ok?.(r); if (m) toast.success(m); invalidate.forEach((k) => void qc.invalidateQueries({ queryKey: k })); },
    onError: (e) => toast.error((e as Error).message),
  });
}

/** One live subscription for the whole app: patches caches and raises toasts. */
export function useLive(onEvent?: (e: LiveEvent) => void) {
  const qc = useQueryClient();
  useEffect(() => data.subscribe((e) => {
    if (e.type === 'approval') {
      void qc.invalidateQueries({ queryKey: ['approvals'] }); void qc.invalidateQueries({ queryKey: keys.stats });
      if (e.isNew) toast(`Calling you: ${e.approval.summary}`, { description: `${e.approval.agent} · pick up to approve` });
      else if (e.approval.result?.ok) toast.success(e.approval.summary, { description: e.approval.result.text });
    }
    if (e.type === 'step') {
      // Shown at once, from what the server just said, without asking it for everything again.
      const doing = e.tool ? { doing: e.text } : {};
      qc.setQueryData<Task[]>(keys.tasks, (l) => l?.map((t) => (t.id === e.taskId ? { ...t, ...doing, steps: [...t.steps, e.text] } : t)));
      qc.setQueryData<JobDetail>([...keys.jobs, e.taskId], (d) => d && { ...d, steps: [...d.steps, e.text] });
      // A run of a repeating job has its own id, so only the server knows which job it belongs to.
      if (qc.getQueryData<Job[]>(keys.jobs)?.some((j) => j.id === e.taskId)) qc.setQueryData<Job[]>(keys.jobs, (l) => l?.map((j) => (j.id === e.taskId ? { ...j, ...doing } : j)));
      else void qc.invalidateQueries({ queryKey: keys.jobs });
    }
    if (e.type === 'refresh') {
      if (e.scope !== 'tasks') { void qc.invalidateQueries({ queryKey: ['approvals'] }); void qc.invalidateQueries({ queryKey: keys.stats }); }
      if (e.scope !== 'approvals') void qc.invalidateQueries({ queryKey: keys.tasks });
      void qc.invalidateQueries({ queryKey: ['activity'] });
      void qc.invalidateQueries({ queryKey: keys.jobs });
      if (e.scope !== 'approvals') void qc.invalidateQueries({ queryKey: keys.knows });
    }
    if (e.type === 'task') void qc.invalidateQueries({ queryKey: keys.tasks });
    if (e.type === 'activity') void qc.invalidateQueries({ queryKey: ['activity'] });
    if (e.type === 'app') { void qc.invalidateQueries({ queryKey: keys.apps }); if (e.connected) toast.success(`${e.app.name} connected`, { description: 'Waiting tasks carry on automatically.' }); }
    onEvent?.(e);
  }), [qc, onEvent]);
}
