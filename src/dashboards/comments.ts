import { randomUUID } from 'node:crypto';
import type { Principal } from '../auth.js';
import { audit } from '../audit.js';
import { UserError } from '../errors.js';
import { isUuid } from '../shared/uuid.js';
import { Dashboards, type PlatformServices } from './service.js';
import { splitBlocks } from './validate.js';

/**
 * Comments on the blocks of a dashboard (CRE-15): whoever sees a dashboard in
 * its team starts a thread on one of its blocks, replies, mentions people who
 * see it too, and resolves the thread when it is done. Comments never change
 * the dashboard; a viewer comments as well. Each person edits and deletes
 * their own; a team lead may delete anyone's. A thread started on a block only
 * the draft has is a discussion of the draft: those who only read the
 * published page never see it, even once the block is published. Nothing is
 * written on an archived dashboard.
 */

export const MAX_COMMENT_CHARS = 2_000;
/** Threads of a dashboard shown at most. */
export const MAX_THREADS = 300;

export interface CommentView {
  id: string;
  author: string | null;
  mine: boolean;
  /** Null once deleted: the comment keeps its place in the thread. */
  body: string | null;
  mentions: { id: string; name: string }[];
  created_at: string;
  edited_at: string | null;
}

export interface ThreadView {
  id: string;
  block: string;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  /** The person asking may mark it resolved or open it again: its author, an editor of the dashboard or a lead. */
  can_resolve: boolean;
  comments: CommentView[];
}

/** Someone to tell about a comment by email. */
export interface CommentNotice {
  to: string;
  name: string;
  /** Mentioned in it, or a reply to a thread they wrote in. */
  why: 'mention' | 'reply';
}

/** Whether a person sees a dashboard's draft, and with it the threads started on the draft. */
export const seesDraft = (d: { can_edit: boolean; version: { kind: string } }) => d.can_edit || d.version.kind === 'draft';

interface Row {
  id: string;
  block: string;
  thread_id: string | null;
  author_id: string | null;
  author: string | null;
  body: string | null;
  mentions: string[];
  created_at: string | Date;
  edited_at: string | Date | null;
  resolved_at: string | Date | null;
  resolved_by_name: string | null;
}

const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

export class DashboardComments {
  readonly #s: PlatformServices;
  readonly #who: Principal;
  readonly #boards: Dashboards;

  constructor(services: PlatformServices, who: Principal) {
    this.#s = services;
    this.#who = who;
    this.#boards = new Dashboards(services, who);
  }

  /**
   * The dashboard as this person may see it: its id, title, whether they edit it, and the blocks they may comment
   * on: those of the version they see, and for those who change it those of its draft too (a review is when
   * comments help most, before the blocks are published).
   */
  async #dashboard(slug: string) {
    const d = await this.#boards.get(slug);
    const blocks = new Set(splitBlocks(d.doc.html).map((b) => b.name));
    // The published page's blocks: a thread on any other is a discussion of the draft.
    const published = d.version.kind === 'published' ? new Set(blocks) : new Set<string>();
    if (d.can_edit && d.version.kind === 'published' && d.unpublished_changes) {
      for (const b of splitBlocks((await this.#boards.get(slug, 'draft')).doc.html)) blocks.add(b.name);
    }
    const [row] = await this.#s.db.query<{ id: string }>('SELECT id FROM dashboards WHERE team_id = $1 AND slug = $2', [this.#who.teamId, slug]);
    return { id: row!.id, slug, title: d.doc.title, canEdit: d.can_edit, seesDraft: seesDraft(d), archived: d.archived, blocks: [...blocks], published };
  }

  /** The dashboard, to write on: an archived one is read only, as the app shows it. */
  async #writable(slug: string) {
    const d = await this.#dashboard(slug);
    if (d.archived) throw new UserError(`"${slug}" is archived: restore it to comment on it.`, 'invalid', 'comment.archived', { p1: slug });
    return d;
  }

  /** Who sees each dashboard, worked out once for this request (a reply asks for it up to twice). */
  readonly #readers = new Map<string, Promise<{ id: string; name: string; email: string; draft: boolean }[]>>();

  /** The members of the team who see the dashboard, and whether they see its draft: the people a comment on it may mention. */
  async people(slug: string): Promise<{ id: string; name: string; email: string; draft: boolean }[]> {
    let readers = this.#readers.get(slug);
    if (!readers) {
      readers = this.#boards.readers(slug).then((list) => list.map((m) => ({ id: m.user_id, name: m.name, email: m.email, draft: m.sees_draft })));
      this.#readers.set(slug, readers);
    }
    return readers;
  }

  /** The newest threads the person may read, up to MAX_THREADS; older: some older ones are not listed. */
  async list(slug: string): Promise<{ threads: ThreadView[]; older: boolean; can_moderate: boolean }> {
    const d = await this.#dashboard(slug);
    const { threads, older } = await this.#threads(d);
    return { threads, older, can_moderate: this.#who.role === 'lead' };
  }

  /** One thread, as the person sees it. */
  async #one(d: { id: string; canEdit: boolean; seesDraft: boolean }, threadId: string): Promise<ThreadView> {
    return (await this.#threads(d, threadId)).threads[0]!;
  }

  async #threads(d: { id: string; canEdit: boolean; seesDraft: boolean }, only?: string): Promise<{ threads: ThreadView[]; older: boolean }> {
    // The newest threads, and one more to tell whether older ones are left out; then their comments.
    const params: unknown[] = [d.id, d.seesDraft, MAX_THREADS + 1];
    if (only) params.push(only);
    const rows = await this.#s.db.query<Row>(
      `WITH t AS (
         SELECT id FROM dashboard_comments
          WHERE dashboard_id = $1 AND thread_id IS NULL AND ($2 OR NOT on_draft) ${only ? 'AND id = $4' : ''}
          ORDER BY created_at DESC, id DESC LIMIT $3)
       SELECT c.id, c.block, c.thread_id, c.author_id, u.name AS author, c.body, c.mentions, c.created_at, c.edited_at, c.resolved_at, r.name AS resolved_by_name
         FROM dashboard_comments c
         LEFT JOIN users u ON u.id = c.author_id
         LEFT JOIN users r ON r.id = c.resolved_by
        WHERE c.dashboard_id = $1 AND (c.id IN (SELECT id FROM t) OR c.thread_id IN (SELECT id FROM t))
        ORDER BY c.created_at, c.id`,
      params,
    );
    const ids = [...new Set(rows.flatMap((r) => r.mentions))];
    const names = new Map(
      ids.length ? (await this.#s.db.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE id = ANY($1::uuid[])', [ids])).map((u) => [u.id, u.name]) : [],
    );
    const view = (r: Row): CommentView => ({
      id: r.id,
      author: r.author,
      mine: r.author_id === this.#who.userId,
      body: r.body,
      mentions: r.mentions.flatMap((id) => (names.has(id) ? [{ id, name: names.get(id)! }] : [])),
      created_at: iso(r.created_at)!,
      edited_at: iso(r.edited_at),
    });
    const tops = rows.filter((r) => r.thread_id === null);
    const threads = tops
      .slice(-MAX_THREADS)
      .map((t) => ({
        id: t.id,
        block: t.block,
        resolved: t.resolved_at !== null,
        resolved_by: t.resolved_by_name,
        resolved_at: iso(t.resolved_at),
        can_resolve: d.canEdit || this.#who.role === 'lead' || t.author_id === this.#who.userId,
        comments: [view(t), ...rows.filter((r) => r.thread_id === t.id).map(view)],
      }));
    return { threads, older: tops.length > MAX_THREADS };
  }

  /** The text of a comment, checked. */
  #body(text: unknown): string {
    const body = typeof text === 'string' ? text.trim() : '';
    if (!body) throw new UserError('Write the comment.', 'invalid', 'comment.empty');
    if (body.length > MAX_COMMENT_CHARS) {
      throw new UserError(`A comment has at most ${MAX_COMMENT_CHARS} characters.`, 'invalid', 'comment.too_long', { p1: MAX_COMMENT_CHARS });
    }
    return body;
  }

  /** Of the people named, those who see the dashboard (its draft, in a thread of the draft) and are named in the text (as @Name). */
  async #mentioned(slug: string, body: string, ids: unknown, draft: boolean): Promise<{ id: string; name: string; email: string }[]> {
    if (!Array.isArray(ids) || !ids.length) return [];
    const wanted = new Set(ids.filter((x): x is string => typeof x === 'string').slice(0, 20));
    const people = await this.people(slug);
    return people.filter((p) => wanted.has(p.id) && p.id !== this.#who.userId && (!draft || p.draft) && body.includes(`@${p.name}`));
  }

  /** Who to tell: the people mentioned, and for a reply those who wrote in the thread before (and still read it). */
  async #notices(slug: string, mentioned: { id: string; name: string; email: string }[], threadId: string | null, draft = false): Promise<CommentNotice[]> {
    const out = new Map<string, CommentNotice>();
    for (const p of mentioned) out.set(p.id, { to: p.email, name: p.name, why: 'mention' });
    if (threadId) {
      const earlier = await this.#s.db.query<{ author_id: string }>(
        'SELECT DISTINCT author_id FROM dashboard_comments WHERE (id = $1 OR thread_id = $1) AND author_id IS NOT NULL AND deleted_at IS NULL',
        [threadId],
      );
      const writers = new Set(earlier.map((r) => r.author_id).filter((id) => id !== this.#who.userId && !out.has(id)));
      if (writers.size) {
        // Only those who still see the dashboard.
        for (const p of await this.people(slug)) if (writers.has(p.id) && (!draft || p.draft)) out.set(p.id, { to: p.email, name: p.name, why: 'reply' });
      }
    }
    return [...out.values()];
  }

  /** A new thread on a block of the version the person sees. */
  async start(slug: string, input: { block: unknown; body: unknown; mentions?: unknown }): Promise<{ thread: ThreadView; notices: CommentNotice[]; title: string }> {
    const d = await this.#writable(slug);
    const block = typeof input.block === 'string' ? input.block.trim() : '';
    if (!d.blocks.includes(block)) {
      throw new UserError(`"${slug}" has no block "${block}" to comment on.`, 'invalid', 'comment.no_block', { p1: slug, p2: block });
    }
    const body = this.#body(input.body);
    const draft = !d.published.has(block);
    const mentioned = await this.#mentioned(slug, body, input.mentions, draft);
    const id = randomUUID();
    await this.#s.db.query(
      `INSERT INTO dashboard_comments (id, dashboard_id, team_id, block, author_id, body, mentions, on_draft) VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8)`,
      [id, d.id, this.#who.teamId, block, this.#who.userId, body, mentioned.map((p) => p.id), draft],
    );
    return { thread: await this.#one(d, id), notices: await this.#notices(slug, mentioned, null), title: d.title };
  }

  /** A thread the person may read. */
  async #thread(d: { id: string; seesDraft: boolean }, threadId: string) {
    if (!isUuid(threadId)) throw new UserError('This thread does not exist.', 'not_found', 'comment.not_found');
    const [t] = await this.#s.db.query<{ id: string; block: string; author_id: string | null; on_draft: boolean }>(
      'SELECT id, block, author_id, on_draft FROM dashboard_comments WHERE id = $1 AND dashboard_id = $2 AND thread_id IS NULL AND ($3 OR NOT on_draft)',
      [threadId, d.id, d.seesDraft],
    );
    if (!t) throw new UserError('This thread does not exist.', 'not_found', 'comment.not_found');
    return t;
  }

  async reply(slug: string, threadId: string, input: { body: unknown; mentions?: unknown }): Promise<{ thread: ThreadView; notices: CommentNotice[]; title: string }> {
    const d = await this.#writable(slug);
    const t = await this.#thread(d, threadId);
    const body = this.#body(input.body);
    const mentioned = await this.#mentioned(slug, body, input.mentions, t.on_draft);
    const notices = await this.#notices(slug, mentioned, t.id, t.on_draft);
    await this.#s.db.query(
      `INSERT INTO dashboard_comments (id, dashboard_id, team_id, block, thread_id, author_id, body, mentions) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid[])`,
      [randomUUID(), d.id, this.#who.teamId, t.block, t.id, this.#who.userId, body, mentioned.map((p) => p.id)],
    );
    // A reply opens a resolved thread again.
    await this.#s.db.query('UPDATE dashboard_comments SET resolved_at = NULL, resolved_by = NULL WHERE id = $1', [t.id]);
    return { thread: await this.#one(d, t.id), notices, title: d.title };
  }

  /** A comment, in a thread the person may read. */
  async #comment(d: { id: string; seesDraft: boolean }, commentId: string) {
    if (!isUuid(commentId)) throw new UserError('This comment does not exist.', 'not_found', 'comment.not_found');
    const [c] = await this.#s.db.query<{ id: string; thread_id: string | null; author_id: string | null; deleted_at: string | Date | null; block: string; mentions: string[]; on_draft: boolean }>(
      `SELECT c.id, c.thread_id, c.author_id, c.deleted_at, c.block, c.mentions, coalesce(t.on_draft, c.on_draft) AS on_draft
         FROM dashboard_comments c LEFT JOIN dashboard_comments t ON t.id = c.thread_id
        WHERE c.id = $1 AND c.dashboard_id = $2 AND ($3 OR NOT coalesce(t.on_draft, c.on_draft))`,
      [commentId, d.id, d.seesDraft],
    );
    if (!c || c.deleted_at !== null) throw new UserError('This comment does not exist.', 'not_found', 'comment.not_found');
    return c;
  }

  /** A person changes the text of their own comment; those it names for the first time are told, as for a new one. */
  async edit(slug: string, commentId: string, input: { body: unknown; mentions?: unknown }): Promise<{ thread: ThreadView; notices: CommentNotice[]; title: string }> {
    const d = await this.#writable(slug);
    const c = await this.#comment(d, commentId);
    if (c.author_id !== this.#who.userId) throw new UserError('Only its author changes a comment.', 'forbidden', 'comment.not_yours');
    const body = this.#body(input.body);
    const mentioned = await this.#mentioned(slug, body, input.mentions, c.on_draft);
    await this.#s.db.query('UPDATE dashboard_comments SET body = $2, mentions = $3::uuid[], edited_at = now() WHERE id = $1', [c.id, body, mentioned.map((p) => p.id)]);
    const before = new Set(c.mentions);
    const notices = await this.#notices(
      slug,
      mentioned.filter((p) => !before.has(p.id)),
      null,
    );
    return { thread: await this.#one(d, c.thread_id ?? c.id), notices, title: d.title };
  }

  /**
   * Deletes a comment: its author, or a lead of the team (recorded). It keeps
   * its place in the thread without its text; a thread left with nothing to
   * read goes.
   */
  async remove(slug: string, commentId: string): Promise<{ thread: ThreadView | null }> {
    const d = await this.#writable(slug);
    const c = await this.#comment(d, commentId);
    const own = c.author_id === this.#who.userId;
    if (!own && this.#who.role !== 'lead') throw new UserError('Only its author or a team lead deletes a comment.', 'forbidden', 'comment.not_yours');
    await this.#s.db.query(`UPDATE dashboard_comments SET body = NULL, mentions = '{}', deleted_at = now() WHERE id = $1`, [c.id]);
    const threadId = c.thread_id ?? c.id;
    const left = await this.#s.db.query('SELECT 1 FROM dashboard_comments WHERE (id = $1 OR thread_id = $1) AND deleted_at IS NULL', [threadId]);
    if (!left.length) await this.#s.db.query('DELETE FROM dashboard_comments WHERE id = $1', [threadId]);
    if (!own) {
      await audit(this.#s.db, {
        organizationId: this.#who.organizationId,
        teamId: this.#who.teamId,
        actorId: this.#who.userId,
        action: 'comment.delete',
        target: `${slug} / ${c.block}`,
        details: { comment: c.id },
      });
    }
    return { thread: left.length ? ((await this.#threads(d, threadId)).threads[0] ?? null) : null };
  }

  /** Marks a thread resolved, or opens it again: its author, an editor of the dashboard or a lead. */
  async resolve(slug: string, threadId: string, on: boolean): Promise<ThreadView> {
    const d = await this.#writable(slug);
    const t = await this.#thread(d, threadId);
    if (!(d.canEdit || this.#who.role === 'lead' || t.author_id === this.#who.userId)) {
      throw new UserError('Its author, an editor of the dashboard or a team lead resolves a thread.', 'forbidden', 'comment.cannot_resolve');
    }
    await this.#s.db.query(
      `UPDATE dashboard_comments SET resolved_at = CASE WHEN $2 THEN COALESCE(resolved_at, now()) END, resolved_by = CASE WHEN $2 THEN COALESCE(resolved_by, $3) END WHERE id = $1`,
      [t.id, on, this.#who.userId],
    );
    return this.#one(d, t.id);
  }

  /**
   * Open threads of a dashboard, for the count beside it: of the threads the
   * person's list shows (the newest, those of the draft only for who sees it).
   */
  static async openCount(db: PlatformServices['db'], teamId: string, slug: string, draft: boolean): Promise<number> {
    const [r] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (
         SELECT c.resolved_at FROM dashboard_comments c JOIN dashboards d ON d.id = c.dashboard_id
          WHERE d.team_id = $1 AND d.slug = $2 AND c.thread_id IS NULL AND ($3 OR NOT c.on_draft)
          ORDER BY c.created_at DESC, c.id DESC LIMIT $4) t
        WHERE t.resolved_at IS NULL`,
      [teamId, slug, draft, MAX_THREADS],
    );
    return r?.n ?? 0;
  }
}
