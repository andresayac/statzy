import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import { CalendarPanel } from '../../web/src/pages/CalendarPanel';
import { ConfirmHost } from '../../web/src/ui';
import { fakeServer } from './fake-server';

/** The team's calendar in Data: everyone reads it, editors and leads note days, change and delete them. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sale = { id: 'e1', day: '2026-12-02', end_day: '2026-12-04', label: 'Winter sale', kind: 'campaign', created_by: 'Ana' };
const outage = { id: 'e2', day: '2026-12-08', end_day: null, label: 'Checkout outage', kind: 'incident', created_by: 'Eva' };

describe('the calendar', () => {
  it('lists the newest first, and notes a day', async () => {
    const server = fakeServer({
      'GET /api/events': () => ({ events: [sale, outage], can_edit: true }),
      'POST /api/events': () => ({ event: { id: 'e3', day: '2026-12-10', end_day: null, label: 'App launch', kind: 'launch', created_by: 'Ana' } }),
    });
    render(<CalendarPanel />);
    const table = await screen.findByRole('table', { name: t('cal.title') });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[1]!.textContent)).toEqual([`${t('cal.kind.incident')} Checkout outage`, `${t('cal.kind.campaign')} Winter sale`]);
    const user = userEvent.setup({ delay: null });
    const day = screen.getByLabelText(t('cal.day')) as HTMLInputElement;
    await user.clear(day);
    await user.type(day, '2026-12-10');
    await user.selectOptions(screen.getByLabelText(t('cal.kind')), 'launch');
    await user.type(screen.getByLabelText(t('cal.label')), ' App launch ');
    await user.click(screen.getByRole('button', { name: t('cal.addGo') }));
    await waitFor(() => expect(server.to('POST /api/events')[0]?.body).toEqual({ day: '2026-12-10', end_day: null, label: 'App launch', kind: 'launch' }));
  });

  it('changes an event in the same form, and deletes one once confirmed', async () => {
    const server = fakeServer({
      'GET /api/events': () => ({ events: [sale], can_edit: true }),
      'PUT /api/events/e1': () => ({ event: sale }),
      'DELETE /api/events/e1': () => ({ ok: true }),
    });
    render(
      <>
        <ConfirmHost />
        <CalendarPanel />
      </>,
    );
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('cal.edit', { label: 'Winter sale' }) }));
    expect(screen.getByText(t('cal.editTitle'))).toBeTruthy();
    expect((screen.getByLabelText(t('cal.endDay')) as HTMLInputElement).value).toBe('2026-12-04');
    const label = screen.getByLabelText(t('cal.label'));
    await user.clear(label);
    await user.type(label, 'Winter sale, week one');
    await user.click(screen.getByRole('button', { name: t('cal.save') }));
    await waitFor(() => expect(server.to('PUT /api/events/e1')[0]?.body).toEqual({ day: '2026-12-02', end_day: '2026-12-04', label: 'Winter sale, week one', kind: 'campaign' }));
    await user.click(await screen.findByRole('button', { name: t('cal.delete', { label: 'Winter sale' }) }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: t('common.delete') }));
    await waitFor(() => expect(server.to('DELETE /api/events/e1')).toHaveLength(1));
  });

  it('lets viewers read it, without the form or the buttons', async () => {
    fakeServer({ 'GET /api/events': () => ({ events: [outage], can_edit: false }) });
    render(<CalendarPanel />);
    expect(await screen.findByText('Checkout outage')).toBeTruthy();
    expect(screen.queryByLabelText(t('cal.label'))).toBeNull();
    expect(screen.queryByRole('button', { name: t('cal.delete', { label: 'Checkout outage' }) })).toBeNull();
  });
});
