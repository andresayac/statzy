import { DashboardComments, type CommentNotice } from '../../dashboards/comments.js';
import { commentMail } from '../../dashboards/comment-mail.js';
import { chosenLanguages, trySend } from '../../mail.js';
import { emailsTurnedOff, notifyByEmail } from '../../notifications.js';
import { body, type ApiApp, type Ctx } from '../kit.js';
import type { RouteContext } from './context.js';

/** Comments on a dashboard's blocks, and the emails about them. */
export function commentRoutes(app: ApiApp, k: RouteContext) {
  const { services, options, db, withTeam } = k;

  /** Emails about a comment: to the people mentioned, and to those who wrote in its thread before. */
  const tellAbout = async (slug: string, title: string, author: string, block: string, body: string, threadId: string, notices: CommentNotice[], who: { teamId: string; userId: string }) => {
    // In the bell first, whatever the mail does.
    const href = `/d/${encodeURIComponent(slug)}?comments=${threadId}`;
    for (const why of ['mention', 'reply'] as const) {
      const to = notices.filter((n) => n.why === why).map((n) => n.to);
      if (to.length) await notifyByEmail(db, { emails: to, teamId: who.teamId, kind: `comment.${why}`, by: who.userId, subject: { href, who: author, title, block } });
    }
    // By email, to those who did not turn these emails off.
    const off = {
      mention: await emailsTurnedOff(db, notices.filter((n) => n.why === 'mention').map((n) => n.to), 'comment.mention'),
      reply: await emailsTurnedOff(db, notices.filter((n) => n.why === 'reply').map((n) => n.to), 'comment.reply'),
    };
    const languages = await chosenLanguages(db, notices.map((n) => n.to));
    for (const n of notices) {
      if (off[n.why].has(n.to.toLowerCase())) continue;
      await trySend(
        options.mailer,
        commentMail({
          to: n.to,
          why: n.why,
          author,
          dashboard: title,
          block,
          body,
          url: `${options.publicUrl.replace(/\/+$/, '')}/d/${encodeURIComponent(slug)}?comments=${threadId}`,
          language: languages.get(n.to.toLowerCase()) ?? options.locale,
        }),
      );
    }
  };

  const commentsOf = (c: Ctx) => {
    const ctx = withTeam(c);
    return { who: ctx.session.principal!, comments: new DashboardComments(services, ctx.session.principal!), dashboards: ctx.dashboards };
  };

  /** The threads of comments on a dashboard's blocks, and the people a comment may mention. */
  app.get('/api/dashboards/:name/comments', async (c) => {
    const ctx = commentsOf(c);
    const name = c.req.param('name');
    const list = await ctx.comments.list(name);
    const people = (await ctx.comments.people(name)).map(({ id, name: n }) => ({ id, name: n, me: id === ctx.who.userId }));
    return c.json({ ...list, people });
  });

  /** A new thread on a block. */
  app.post('/api/dashboards/:name/comments', async (c) => {
    const ctx = commentsOf(c);
    const name = c.req.param('name');
    const b = await body(c);
    const { thread, notices, title } = await ctx.comments.start(name, { block: b['block'], body: b['body'], mentions: b['mentions'] });
    // Sent after the answer: a slow mail server does not hold the person's comment.
    void tellAbout(name, title, ctx.who.userName, thread.block, thread.comments[0]!.body ?? '', thread.id, notices, ctx.who).catch(() => undefined);
    return c.json({ thread });
  });

  app.post('/api/dashboards/:name/comments/:thread/replies', async (c) => {
    const ctx = commentsOf(c);
    const name = c.req.param('name');
    const b = await body(c);
    const { thread, notices, title } = await ctx.comments.reply(name, c.req.param('thread'), { body: b['body'], mentions: b['mentions'] });
    void tellAbout(name, title, ctx.who.userName, thread.block, thread.comments.at(-1)!.body ?? '', thread.id, notices, ctx.who).catch(() => undefined);
    return c.json({ thread });
  });

  app.patch('/api/dashboards/:name/comments/:comment', async (c) => {
    const ctx = commentsOf(c);
    const name = c.req.param('name');
    const b = await body(c);
    const { thread, notices, title } = await ctx.comments.edit(name, c.req.param('comment'), { body: b['body'], mentions: b['mentions'] });
    // Those it names for the first time hear of it as of a new comment.
    const edited = thread.comments.find((m) => m.id === c.req.param('comment'));
    void tellAbout(name, title, ctx.who.userName, thread.block, edited?.body ?? '', thread.id, notices, ctx.who).catch(() => undefined);
    return c.json({ thread });
  });

  app.delete('/api/dashboards/:name/comments/:comment', async (c) => {
    const ctx = commentsOf(c);
    return c.json(await ctx.comments.remove(c.req.param('name'), c.req.param('comment')));
  });

  app.put('/api/dashboards/:name/comments/:thread/resolved', async (c) => {
    const ctx = commentsOf(c);
    const on = (await body(c))['resolved'] === true;
    return c.json({ thread: await ctx.comments.resolve(c.req.param('name'), c.req.param('thread'), on) });
  });
}
