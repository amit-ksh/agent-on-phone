import type { WebSocket } from 'ws';
import { appendTranscript } from './calls.ts';

/**
 * Agent-O-Phone's voice on one call. A reply can be said in parts while it is still being written; in the transcript it is one
 * line, with how long the person waited for its first word.
 */
export function speaker(ws: WebSocket, callId: () => string | undefined, onSaid: (soFar: string) => void = () => {}) {
  let saying = '', askedAt = 0, took: number | undefined;
  const waits: number[] = [];
  const keep = () => {
    const id = callId();
    if (saying && id) appendTranscript(id, 'assistant', saying, took);
    saying = '';
    took = undefined;
  };
  return {
    say(text: string, last = true) {
      if (ws.readyState !== ws.OPEN || (!text && !saying)) return;
      ws.send(JSON.stringify({ type: 'text', token: last ? text : `${text} `, last }));
      if (askedAt) { took = Date.now() - askedAt; waits.push(took); askedAt = 0; }
      saying = `${saying} ${text}`.trim();
      onSaid(saying);
      if (last) keep();
    },
    /** They finished saying something: the wait for an answer starts now. */
    heard() { keep(); askedAt = Date.now(); },
    get inTheMiddle() { return !!saying; },
    /** The call is over. */
    close() {
      keep();
      if (!waits.length) return;
      const w = [...waits].sort((a, b) => a - b);
      console.log(`[voice] ${callId()}: ${w.length} replies started after ${w[w.length >> 1]} ms, the slowest after ${w.at(-1)} ms`);
    },
  };
}
