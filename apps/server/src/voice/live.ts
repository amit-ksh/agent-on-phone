/** Calls that are going on now, so an answer that is ready can be said instead of sent. One server, so memory is enough. */
export interface LiveCall {
  /** Says a result of something asked on this call. False if it can't be said here and should be sent. */
  tell(taskId: string, text: string): boolean;
  /** Asks a task's question; what they say next is the answer. */
  ask(id: string, question: string, of?: 'task' | 'goal'): boolean;
  /** Something they typed in the chat while they talk: it is part of the talk, and answered aloud. */
  wrote(text: string): boolean;
  /** Tells them about a message that was just sent, asked for before this call. */
  mention(text: string): void;
  /** Says that a payment they are making right now went through. */
  paid(text: string): boolean;
}
const live = new Map<string, LiveCall>();
export const goLive = (userId: string, c: LiveCall) => { live.set(userId, c); return () => { if (live.get(userId) === c) live.delete(userId); }; };
export const onLiveCall = (userId: string) => live.has(userId);
export const paidOnCall = (userId: string, text: string) => live.get(userId)?.paid(text) ?? false;
export const tellOnCall = (userId: string, taskId: string, text: string) => live.get(userId)?.tell(taskId, text) ?? false;
export const askOnCall = (userId: string, id: string, question: string, of: 'task' | 'goal' = 'task') => live.get(userId)?.ask(id, question, of) ?? false;
export const wroteOnCall = (userId: string, text: string) => live.get(userId)?.wrote(text) ?? false;
export const mentionOnCall = (userId: string, text: string) => live.get(userId)?.mention(text);
