import { audit } from '../../audit.js';
import type { McpServices } from '../../mcp.js';
import { createEvent, deleteEvent, listEvents, updateEvent } from '../../team-events.js';
import { body, memberOf, type ApiApp } from '../kit.js';

/**
 * The active team's calendar: everyone in the team reads it; editors and leads write it. Its time charts mark
 * these days, and the assistant reads them before it explains a change.
 */
export function eventRoutes(app: ApiApp, services: McpServices) {
  const db = services.db;

  /** The events that touch a span of days: ?from=&to= (YYYY-MM-DD), ?kind= one kind. */
  app.get('/api/events', async (c) => {
    const { who } = memberOf(c);
    return c.json({ events: await listEvents(db, who.teamId, { from: c.req.query('from'), to: c.req.query('to'), kind: c.req.query('kind') }), can_edit: who.role !== 'viewer' });
  });

  app.post('/api/events', async (c) => {
    const { who } = memberOf(c);
    const event = await createEvent(db, who, (await body(c)) as Record<string, unknown>);
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'event.create', target: event.label, details: { day: event.day, kind: event.kind } });
    return c.json({ event });
  });

  app.put('/api/events/:id', async (c) => {
    const { who } = memberOf(c);
    const event = await updateEvent(db, who, c.req.param('id'), (await body(c)) as Record<string, unknown>);
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'event.update', target: event.label, details: { day: event.day, kind: event.kind } });
    return c.json({ event });
  });

  app.delete('/api/events/:id', async (c) => {
    const { who } = memberOf(c);
    await deleteEvent(db, who, c.req.param('id'));
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'event.delete', target: c.req.param('id') });
    return c.json({ ok: true });
  });
}
