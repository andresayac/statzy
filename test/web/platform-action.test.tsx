import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AppAction } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { ActionCard } from '../../web/src/pages/ActionCard';
import { fakeServer } from './fake-server';

/** A schedule the assistant proposes, shown in words, set up only on confirmation. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const action = (over: Partial<AppAction> = {}): AppAction => ({
  id: 'a1',
  app: 'statzy',
  tool: 'propose_scheduled_question',
  title: null,
  args: { question: 'Did returns go above 5 %?', frequency: 'weekly', weekday: 1, hour: 8, alert_when: 'only above 5 %' },
  status: 'pending',
  result: null,
  created_at: '2026-12-10T08:00:00Z',
  expires_at: '2026-12-10T09:00:00Z',
  decided_at: null,
  ...over,
});

describe('a proposed schedule', () => {
  it('says in words what would be set up, for whom and when, and sets it up on confirmation', async () => {
    const server = fakeServer({ 'POST /api/chat/c1/actions/a1': () => ({ action: action({ status: 'done', decided_at: '2026-12-10T08:01:00Z' }) }) });
    render(<ActionCard conversation="c1" action={action()} />);
    expect(screen.getByText(t('action.platform.asks.question'))).toBeTruthy();
    expect(screen.getByText('Did returns go above 5 %?')).toBeTruthy();
    const monday = new Date(2026, 0, 5).toLocaleDateString('en', { weekday: 'long' });
    expect(screen.getByText(t('schedule.when.weekly', { day: monday, at: '08:00' }))).toBeTruthy();
    expect(screen.getByText(t('action.arg.toYou'))).toBeTruthy();
    expect(screen.getByText(t('action.platform.notYet'))).toBeTruthy();
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: t('action.confirm') }));
    await waitFor(() => expect(server.to('POST /api/chat/c1/actions/a1')).toHaveLength(1));
    expect(server.to('POST /api/chat/c1/actions/a1')[0]!.body).toEqual({ decision: 'confirm' });
    await screen.findByText(t('action.platform.question'));
  });

  it('names the dashboard and the people of a proposed delivery', () => {
    fakeServer({});
    render(<ActionCard conversation="c1" action={action({ tool: 'propose_delivery', args: { dashboard: 'sales', frequency: 'daily', hour: 7, recipients: ['ana@demo.com', 'eva@demo.com'], attach_pdf: true } })} />);
    expect(screen.getByText(t('action.platform.asks.delivery'))).toBeTruthy();
    expect(screen.getByText('sales')).toBeTruthy();
    expect(screen.getByText('ana@demo.com, eva@demo.com')).toBeTruthy();
    expect(screen.getByText(t('schedule.when.daily', { at: '07:00' }))).toBeTruthy();
  });
});
