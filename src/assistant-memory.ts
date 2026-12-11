import { randomUUID } from 'node:crypto';
import type { Principal } from './auth.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { saveGuide } from './guides.js';
import { notify, teamLeads } from './notifications.js';
import { GUIDE_LIMITS } from './shared/skill.js';
import type { GuideSuggestion, PersonalNotes } from './shared/api/memory.js';

export type { GuideSuggestion, PersonalNotes } from './shared/api/memory.js';

/**
 * Memory with consent (FEAT-17). Two kinds, both written by a person:
 *
 * - A person's notes: what the assistant should know about them (their
 *   region, the figures they follow, how they like answers), in their words,
 *   sent with each of their conversations in the team as their wishes, never
 *   above the platform's rules. They write it, or confirm what the assistant
 *   proposes (remember, scope "me") on a card.
 * - Notes for the team's guides: a rule of the team's data someone gave in a
 *   conversation ("returns never count as sales here"), proposed by the
 *   assistant (remember, scope "team"), confirmed by the person asking, and
 *   added to a guide only when a lead accepts it, as it is or changed.
 *
 * Nothing is kept silently: text that came from data or a tool reaches
 * memory only through a person who saw it. Runs nobody watches read the notes
 * and never propose any.
 */

/** Characters a person's notes have at most. */
export const MAX_NOTES = 2_000;
/** Characters of one note proposed or suggested. */
export const MAX_NOTE = 500;
/** Suggestions waiting for a lead, at most, per team. */
export const MAX_PENDING = 100;
/** The guide accepted suggestions go to when none is named. */
export const TEAM_NOTES_GUIDE = 'team-notes';

const iso = (v: string | Date) => new Date(v).toISOString();
const clean = (text: unknown, max: number) => (typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim().slice(0, max + 1) : '');

/** The person's notes in this team, or null. */
export async function personalNotes(db: Db, who: Principal): Promise<PersonalNotes | null> {
  const [row] = await db.query<{ text: string; updated_at: string | Date }>('SELECT text, updated_at FROM assistant_notes WHERE user_id = $1 AND team_id = $2', [who.userId, who.teamId]);
  return row ? { text: row.text, updated_at: iso(row.updated_at) } : null;
}

/** Writes the person's notes; empty takes them away. */
export async function setPersonalNotes(db: Db, who: Principal, text: unknown): Promise<PersonalNotes | null> {
  const t = clean(text, MAX_NOTES);
  if (t.length > MAX_NOTES) throw new UserError(`Keep it to ${MAX_NOTES.toLocaleString('en-US')} characters.`, 'invalid', 'memory.too_long', { p1: MAX_NOTES });
  if (!t) {
    await db.query('DELETE FROM assistant_notes WHERE user_id = $1 AND team_id = $2', [who.userId, who.teamId]);
    return null;
  }
  await db.query(
    `INSERT INTO assistant_notes (user_id, team_id, text, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id, team_id) DO UPDATE SET text = EXCLUDED.text, updated_at = now()`,
    [who.userId, who.teamId, t],
  );
  return personalNotes(db, who);
}

/** Adds a line to the person's notes (a proposal they confirmed). */
export async function addPersonalNote(db: Db, who: Principal, line: string): Promise<PersonalNotes> {
  const now = await personalNotes(db, who);
  const next = now ? `${now.text}\n- ${line.trim()}` : `- ${line.trim()}`;
  if (next.length > MAX_NOTES) {
    throw new UserError(`Your notes for the assistant are full (${MAX_NOTES.toLocaleString('en-US')} characters): shorten them first.`, 'invalid', 'memory.full', { p1: MAX_NOTES });
  }
  return (await setPersonalNotes(db, who, next))!;
}

function suggestionText(text: unknown): string {
  const t = clean(text, MAX_NOTE);
  if (!t || t.length > MAX_NOTE) throw new UserError(`Write the note in up to ${MAX_NOTE} characters.`, 'invalid', 'memory.bad_note', { p1: MAX_NOTE });
  return t;
}

/** A note for the team's guides, waiting for a lead; the team's leads are told. */
export async function suggestGuideNote(db: Db, who: Principal, input: { text: unknown; guide?: unknown; why?: unknown; conversationId?: string | null }): Promise<GuideSuggestion> {
  const text = suggestionText(input.text);
  const named = typeof input.guide === 'string' && input.guide.trim() ? input.guide.trim() : null;
  // A guide the team has; another name is left for the lead to choose.
  const guide = named && (await db.query('SELECT 1 FROM team_guides WHERE team_id = $1 AND name = $2', [who.teamId, named])).length ? named : null;
  const why = typeof input.why === 'string' && input.why.trim() ? input.why.trim().slice(0, MAX_NOTE) : null;
  const [count] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM guide_suggestions WHERE team_id = $1 AND status = 'pending'", [who.teamId]);
  if ((count?.n ?? 0) >= MAX_PENDING) {
    throw new UserError('The team’s leads have many suggestions waiting already: this one was not kept.', 'invalid', 'memory.too_many', { p1: MAX_PENDING });
  }
  const id = randomUUID();
  await db.query(
    'INSERT INTO guide_suggestions (id, team_id, guide, text, why, suggested_by, conversation_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [id, who.teamId, guide, text, why, who.userId, input.conversationId ?? null],
  );
  await notify(db, { userIds: await teamLeads(db, who.teamId), teamId: who.teamId, kind: 'guide.suggestion', subject: { href: `/admin/t/${who.organizationSlug}/${who.teamSlug}?tab=guides`, by: who.userName, text: text.slice(0, 120) }, by: who.userId }).catch(
    () => undefined,
  );
  return (await listSuggestions(db, who.teamId, 'all')).find((s) => s.id === id)!;
}

/** The team's suggestions: those waiting (oldest first), or every one of the last 90 days (newest first). */
export async function listSuggestions(db: Db, teamId: string, which: 'pending' | 'all' = 'pending'): Promise<GuideSuggestion[]> {
  const rows = await db.query<{
    id: string;
    guide: string | null;
    text: string;
    why: string | null;
    by: string | null;
    conversation_id: string | null;
    created_at: string | Date;
    status: GuideSuggestion['status'];
    added_to: string | null;
    decided_by: string | null;
    decided_at: string | Date | null;
  }>(
    `SELECT s.id, s.guide, s.text, s.why, u.name AS by, s.conversation_id, s.created_at, s.status, s.added_to, d.name AS decided_by, s.decided_at
       FROM guide_suggestions s LEFT JOIN users u ON u.id = s.suggested_by LEFT JOIN users d ON d.id = s.decided_by
      WHERE s.team_id = $1 AND (${which === 'pending' ? "s.status = 'pending'" : "s.created_at > now() - interval '90 days'"})
      ORDER BY s.created_at ${which === 'pending' ? 'ASC' : 'DESC'} LIMIT 200`,
    [teamId],
  );
  return rows.map((r) => ({ ...r, created_at: iso(r.created_at), decided_at: r.decided_at ? iso(r.decided_at) : null }));
}

/**
 * A lead (the caller checks it) accepts a suggestion (added to a guide of the team, as it is or as they changed it; to the team's notes
 * guide, made then, when none is named) or rejects it.
 */
export async function decideSuggestion(
  db: Db,
  who: { teamId: string; userId: string },
  id: string,
  input: { accept: unknown; guide?: unknown; text?: unknown },
): Promise<GuideSuggestion> {
  const [s] = /^[0-9a-f-]{36}$/i.test(id)
    ? await db.query<{ id: string; guide: string | null; text: string; status: string }>('SELECT id, guide, text, status FROM guide_suggestions WHERE id = $1 AND team_id = $2', [id, who.teamId])
    : [];
  if (!s) throw new UserError('This suggestion does not exist.', 'not_found', 'memory.not_found');
  if (s.status !== 'pending') throw new UserError('This suggestion was decided already.', 'invalid', 'memory.decided');
  if (input.accept !== true) {
    await db.query("UPDATE guide_suggestions SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1", [id, who.userId]);
    return (await listSuggestions(db, who.teamId, 'all')).find((x) => x.id === id)!;
  }
  const text = input.text === undefined ? s.text : suggestionText(input.text);
  const target = typeof input.guide === 'string' && input.guide.trim() ? input.guide.trim() : (s.guide ?? TEAM_NOTES_GUIDE);
  const [guide] = await db.query<{ description: string; body: string }>('SELECT description, body FROM team_guides WHERE team_id = $1 AND name = $2', [who.teamId, target]);
  if (guide) {
    const body = `${guide.body.trimEnd()}\n\n- ${text}`;
    if (body.length > GUIDE_LIMITS.body) throw new UserError(`"${target}" would be too long: add the note to another guide.`, 'invalid', 'memory.guide_full', { p1: target });
    await saveGuide(db, { teamId: who.teamId, userId: who.userId, guide: { name: target, description: guide.description, body }, previous: target });
  } else if (target === TEAM_NOTES_GUIDE) {
    await saveGuide(db, {
      teamId: who.teamId,
      userId: who.userId,
      guide: {
        name: TEAM_NOTES_GUIDE,
        description: "The team's rules and facts about its data, from its conversations with the assistant: read it before answering a question about the team's figures.",
        body: `# Team notes\n\nRules and facts the team's leads accepted from conversations with the assistant.\n\n- ${text}`,
      },
    });
  } else {
    throw new UserError(`There is no guide "${target}" in this team.`, 'not_found', 'guide.not_found', { p1: target });
  }
  await db.query("UPDATE guide_suggestions SET status = 'accepted', text = $3, added_to = $4, decided_by = $2, decided_at = now() WHERE id = $1", [id, who.userId, text, target]);
  return (await listSuggestions(db, who.teamId, 'all')).find((x) => x.id === id)!;
}
