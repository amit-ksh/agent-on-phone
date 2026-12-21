import { EventEmitter } from 'node:events';

/** In-process bus. The dashboard subscribes over SSE (/api/events). */
export type BusEvent =
  | { type: 'task.updated'; taskId: string; status: string }
  | { type: 'task.event'; taskId: string; kind: string; message: string }
  | { type: 'approval.updated'; approvalId: string; status: string }
  | { type: 'call.updated'; callId: string; status: string; purpose: string }
  | { type: 'call.transcript'; callId: string; role: 'user' | 'assistant'; text: string };

const emitter = new EventEmitter();
emitter.setMaxListeners(100);

export const bus = {
  emit: (e: BusEvent) => emitter.emit('event', e),
  on: (fn: (e: BusEvent) => void) => {
    emitter.on('event', fn);
    return () => emitter.off('event', fn);
  },
};
