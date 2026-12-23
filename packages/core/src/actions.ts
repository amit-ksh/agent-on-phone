import { z } from 'zod';

/** Actions are the exact thing that runs after approval. Payloads are strict: unknown keys are rejected. */
export const SendEmailPayload = z.strictObject({
  to: z.array(z.email()).min(1).max(10),
  cc: z.array(z.email()).max(10).optional(),
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(20_000),
  reply_to_message_id: z.string().optional(),
});

export const PaymentPayload = z.strictObject({
  amount_cents: z.number().int().positive(),
  currency: z.string().length(3),
  payee: z.string().min(1).max(200),
  reference: z.string().max(200).optional(),
});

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
