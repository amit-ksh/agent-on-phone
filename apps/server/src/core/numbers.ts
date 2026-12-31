import { config } from '../config.ts';
import { one } from '../db/index.ts';

/** Numbers Agent-O-Phone never dials: premium-rate and shared-cost lines. */
const REFUSED = /^\+(1900|1976|4487|4490|449|338\d9|979|88[23]|870)/;

/** Whether the person with this number told Agent-O-Phone not to contact them (signup/index.ts, `block`). */
export const askedNotToCall = (phone: string) => !!one("SELECT 1 FROM signups WHERE phone = ? AND step = 'blocked'", phone);

/** Why Agent-O-Phone won't phone someone else at this number, or null if it may. */
export function numberProblem(to: string): string | null {
  if (REFUSED.test(to)) return 'that is a premium-rate number';
  if (to === config.TWILIO_PHONE_NUMBER) return "that is Agent-O-Phone's own number";
  if (askedNotToCall(to)) return 'the person with that number asked me not to call them';
  return null;
}
