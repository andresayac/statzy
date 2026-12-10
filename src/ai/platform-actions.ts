import { randomUUID } from 'node:crypto';
import type { BetaTool } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { z } from 'zod';
import type { Db } from '../db.js';
import { actionView, type ActionRow, type ActionView } from '../apps/calls.js';
import { FREQUENCIES } from '../schedules/when.js';

/**
 * What the assistant may set up for the person, never by itself: a question
 * asked on a schedule, a dashboard delivered by email. Each tool only proposes;
 * the person sees the exact values on the card that application actions use
 * and confirms (it is set up as they would in the form, with their
 * permissions) or rejects it. Never offered on a schedule or in a shared
 * conversation, and at most three per answer.
 */

/** The application name platform actions are kept under, next to the team's applications' actions. */
export const PLATFORM_APP = 'statzy';
export const PROPOSE_QUESTION = 'propose_scheduled_question';
export const PROPOSE_DELIVERY = 'propose_delivery';
export const PLATFORM_ACTIONS = new Set([PROPOSE_QUESTION, PROPOSE_DELIVERY]);
export const MAX_PROPOSALS_PER_TURN = 3;

const when = {
  frequency: z.enum(FREQUENCIES).describe('hourly (deliveries only), daily, weekdays (Monday to Friday), weekly or monthly.'),
  weekday: z.number().int().min(1).max(7).optional().describe('For weekly: 1 (Monday) to 7 (Sunday).'),
  month_day: z.number().int().min(1).max(28).optional().describe('For monthly: 1 to 28.'),
  hour: z.number().int().min(0).max(23).describe("Hour of the day, in the team's time zone."),
};

export const ProposeQuestionSchema = z.object({
  question: z.string().min(1).max(2_000).describe('The question to ask on each run, in the words the person would use.'),
  ...when,
  alert_when: z.string().max(500).optional().describe("Only for an alert: when to send the answer, in the person's words (\"only when returns go above 5 %\")."),
  recipients: z.array(z.string().max(254)).max(20).optional().describe("Emails of members of the team who get the answer. Leave it out for the person alone."),
});

export const ProposeDeliverySchema = z.object({
  dashboard: z.string().min(1).max(200).describe('The name of the published dashboard to send.'),
  ...when,
  recipients: z.array(z.string().max(254)).min(1).max(50).describe('Emails it goes to.'),
  attach_pdf: z.boolean().optional().describe('Attach the dashboard as a PDF.'),
  filters: z.record(z.string(), z.unknown()).optional().describe('Filter values: a relative period such as last_7_days for date filters, values for list filters.'),
});

const toolOf = (name: string, description: string, schema: z.ZodType): BetaTool => {
  const input = z.toJSONSchema(schema) as Record<string, unknown>;
  delete input['$schema'];
  return { name, description, input_schema: input as BetaTool['input_schema'], eager_input_streaming: true };
};

export const PROPOSE_QUESTION_TOOL = toolOf(
  PROPOSE_QUESTION,
  'Propose a question the assistant asks again on a schedule, its answer emailed to the person (or members of the team they name), optionally only when a condition holds. It does nothing by itself: the person confirms or rejects it on a card, and you learn which with their next message. Use it when the person asks to be told something regularly or when something happens.',
  ProposeQuestionSchema,
);

export const PROPOSE_DELIVERY_TOOL = toolOf(
  PROPOSE_DELIVERY,
  "Propose emailing a published dashboard on a schedule. It does nothing by itself: the person confirms or rejects it on a card, and you learn which with their next message. Only people who edit the dashboard can set one up, and addresses outside the team only on domains the organization allows.",
  ProposeDeliverySchema,
);

/** Checks a proposal's values. */
export function parseProposal(tool: string, input: unknown): { args: Record<string, unknown> } | { error: string } {
  const schema = tool === PROPOSE_QUESTION ? ProposeQuestionSchema : ProposeDeliverySchema;
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: `The proposal does not have the expected shape: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` };
  const a = parsed.data as { frequency: string; weekday?: number; month_day?: number };
  if (a.frequency === 'weekly' && !a.weekday) return { error: 'A weekly schedule needs weekday (1 Monday to 7 Sunday).' };
  if (a.frequency === 'monthly' && !a.month_day) return { error: 'A monthly schedule needs month_day (1 to 28).' };
  if (tool === PROPOSE_QUESTION && a.frequency === 'hourly') return { error: 'A scheduled question runs at most once a day: daily, weekdays, weekly or monthly.' };
  return { args: parsed.data as Record<string, unknown> };
}

/** Keeps a proposal as a pending action of the conversation, shown on a card. */
export async function proposeAction(db: Db, input: { conversationId: string; turn: number; toolUseId: string; teamId: string; tool: string; args: Record<string, unknown> }): Promise<ActionView> {
  const rows = await db.query<ActionRow>(
    `INSERT INTO app_actions (id, conversation_id, turn, tool_use_id, team_id, app_id, app, tool, title, tool_hash, args)
     VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, NULL, 'platform', $8) RETURNING *`,
    [randomUUID(), input.conversationId, input.turn, input.toolUseId, input.teamId, PLATFORM_APP, input.tool, JSON.stringify(input.args)],
  );
  return actionView(rows[0]!);
}
