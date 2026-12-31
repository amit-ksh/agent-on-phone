import { z } from 'zod';

/** One of the user's own files. The hash pins its exact contents, so it is part of what they approve. */
export const Attachment = z.strictObject({
  file_id: z.string().min(1).max(60),
  name: z.string().min(1).max(120),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type Attachment = z.infer<typeof Attachment>;

/** Actions are the exact thing that runs after approval. Payloads are strict: unknown keys are rejected. */
export const SendEmailPayload = z.strictObject({
  to: z.array(z.email()).min(1).max(10),
  cc: z.array(z.email()).max(10).optional(),
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(20_000),
  reply_to_message_id: z.string().optional(),
  attachments: z.array(Attachment).min(1).max(5).optional(),
});

export const PaymentPayload = z.strictObject({
  amount_cents: z.number().int().positive(),
  currency: z.string().length(3),
  payee: z.string().min(1).max(200),
  reference: z.string().max(200).optional(),
});

/** A form on a public website. Labels, options and the button are what the server read on the page, never an agent's words. */
export const FormField = z.strictObject({
  key: z.string().max(20),
  label: z.string().min(1).max(300),
  type: z.enum(['text', 'long_text', 'choice', 'search_choice', 'checkbox', 'file']),
  value: z.string().max(10_000),
  options: z.array(z.string().max(200)).max(300).optional(),
  required: z.boolean().optional(),
  file: Attachment.optional(),
});
export type FormField = z.infer<typeof FormField>;
export const SubmitFormPayload = z.strictObject({
  url: z.url().max(2000),
  site: z.string().min(1).max(253),
  title: z.string().min(1).max(200),
  button: z.string().min(1).max(100),
  /** Fingerprint of the form that was read. If the page differs when it's time to send, nothing is sent. */
  form: z.string().max(80),
  fields: z.array(FormField).min(1).max(80),
});

/** Agent-O-Phone phones a business for the user, and may only say what is written here. */
export const PhoneCallPayload = z.strictObject({
  to: z.string().regex(/^\+[1-9]\d{6,14}$/, 'a phone number like +14155550123'),
  name: z.string().min(1).max(120),
  goal: z.string().min(5).max(600),
  may_share: z.array(z.string().min(1).max(200)).max(12).default([]),
});

/**
 * Agent-O-Phone phones someone the user cares about again and again, to ask or tell them a few exact things. One yes covers this
 * person, these times and these words until the last day, and nothing else.
 */
export const CheckInPayload = z.strictObject({
  to: z.string().regex(/^\+[1-9]\d{6,14}$/, 'a phone number like +14155550123'),
  /** What the user calls them: "Mum". */
  name: z.string().min(1).max(60),
  /** Said to them word for word, or in their language. */
  say: z.array(z.string().min(2).max(200)).min(1).max(5),
  /** Times on their own clock. */
  at: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(3),
  /** Every day when left out. */
  days: z.array(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])).min(1).max(6).optional(),
  zone: z.string().min(1).max(60),
  /** Said with the times when their clock isn't the user's: "London time". */
  zone_name: z.string().max(60).optional(),
  /** The last day. No yes lasts longer than 30 days. */
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  language: z.string().min(2).max(10),
});
export type CheckInPayload = z.infer<typeof CheckInPayload>;

/** Buying something from a store. Prices, fees and the address are what the store said, never an agent's words. */
export const OrderPayload = z.strictObject({
  store: z.string().regex(/^[a-z0-9_]{2,40}$/),
  store_name: z.string().min(1).max(80),
  items: z.array(z.strictObject({ id: z.string().min(1).max(120), name: z.string().min(1).max(200), qty: z.number().int().min(1).max(99), price_cents: z.number().int().nonnegative() })).min(1).max(60),
  fees: z.array(z.strictObject({ label: z.string().min(1).max(80), cents: z.number().int() })).max(12).default([]),
  total_cents: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  address: z.string().min(3).max(300),
  pay_with: z.string().min(1).max(60),
}).refine((o) => o.items.reduce((n, i) => n + i.qty * i.price_cents, 0) + o.fees.reduce((n, f) => n + f.cents, 0) === o.total_cents, 'the total must be the sum of the items and fees');
export type OrderPayload = z.infer<typeof OrderPayload>;

export const GenericPayload = z.record(z.string(), z.unknown());

/** A connected-app action run through Composio after approval, e.g. GITHUB_CREATE_AN_ISSUE. */
export const ToolCallPayload = z.strictObject({
  toolkit: z.string().regex(/^[a-z0-9_]{2,60}$/, 'lower-case toolkit slug, e.g. github'),
  tool: z.string().regex(/^[A-Z0-9]+(_[A-Z0-9]+)+$/, 'Composio tool slug, e.g. GITHUB_CREATE_AN_ISSUE').max(120),
  arguments: z.record(z.string(), z.unknown()),
});

export const Action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('send_email'), payload: SendEmailPayload }),
  z.strictObject({ type: z.literal('payment'), payload: PaymentPayload }),
  z.strictObject({ type: z.literal('delete_data'), payload: GenericPayload }),
  z.strictObject({ type: z.literal('account_change'), payload: GenericPayload }),
  z.strictObject({ type: z.literal('booking'), payload: GenericPayload }),
  z.strictObject({ type: z.literal('post_message'), payload: GenericPayload }),
  z.strictObject({ type: z.literal('custom'), payload: GenericPayload }),
  z.strictObject({ type: z.literal('report'), payload: GenericPayload }),
  z.strictObject({ type: z.literal('tool_call'), payload: ToolCallPayload }),
  z.strictObject({ type: z.literal('submit_form'), payload: SubmitFormPayload }),
  z.strictObject({ type: z.literal('phone_call'), payload: PhoneCallPayload }),
  z.strictObject({ type: z.literal('order'), payload: OrderPayload }),
  z.strictObject({ type: z.literal('check_in_calls'), payload: CheckInPayload }),
]);
export type Action = z.infer<typeof Action>;
export type ActionType = Action['type'];

export const ApprovalOption = z.enum(['approve', 'edit', 'cancel']);

export const CreateApprovalRequest = z.strictObject({
  summary: z.string().min(1).max(500),
  action: Action,
  context_urls: z.array(z.url()).max(10).optional(),
  options: z.array(ApprovalOption).min(1).default(['approve', 'edit', 'cancel']),
  expires_in: z.number().int().min(60).max(7 * 24 * 3600).default(3600),
  callback_url: z.url().optional(),
  idempotency_key: z.string().max(200).optional(),
});
export type CreateApprovalRequest = z.infer<typeof CreateApprovalRequest>;

export const CreateTaskRequest = z.strictObject({
  prompt: z.string().min(1).max(4000),
  /** How to bring the result: 'sms' means a message (WhatsApp or SMS). A call only when asked for. */
  deliver: z.enum(['call', 'sms', 'email']).default('sms'),
});
export type CreateTaskRequest = z.infer<typeof CreateTaskRequest>;
