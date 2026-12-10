/**
 * The tasks the assistant does, each done by the model an organization chose
 * for it: building dashboards, planning one in the creation wizard, analysis
 * conversations, questions asked on a schedule, and reading a picture.
 */
export const AI_ROLES = ['build', 'plan', 'analysis', 'scheduled', 'vision'] as const;
export type AiRole = (typeof AI_ROLES)[number];

export function isAiRole(value: unknown): value is AiRole {
  return typeof value === 'string' && (AI_ROLES as readonly string[]).includes(value);
}
