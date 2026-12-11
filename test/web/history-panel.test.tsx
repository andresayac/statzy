import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import { HistoryPanel } from '../../web/src/pages/HistoryPanel';
import { fakeServer } from './fake-server';

/** The versions of a dashboard: a page at a time, and what each changed. */

afterEach(() => {
  vi.unstubAllGlobals();
});

const at = new Date().toISOString();
const version = (number: number, changes: Record<string, unknown> = {}) => ({
  number,
  author: 'Ana',
  source: 'web',
  saved_at: at,
  changes: { added: [], changed: [], removed: [], settings: false, ...changes },
});

describe('the history panel', () => {
  it('shows older versions on request, below the ones listed, and says what moved or changed the look', async () => {
    const server = fakeServer({
      'GET /api/dashboards/sales/versions': (req) =>
        req.query.get('before') === '3'
          ? { draft: 4, published: null, more: false, versions: [version(2, { look: true }), version(1)] }
          : { draft: 4, published: null, more: true, versions: [version(4, { moved: true }), version(3)] },
    });
    render(<HistoryPanel name="sales" shown={4} reloadKey={0} busy={false} onView={() => undefined} onRestore={() => undefined} />);
    expect(await screen.findByText(t('hist.moved'))).toBeTruthy();
    expect(screen.queryByText(t('hist.version', { n: 2 }))).toBeNull();
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: t('hist.older') }));
    expect(await screen.findByText(t('hist.version', { n: 2 }))).toBeTruthy();
    expect(screen.getByText(t('hist.look'))).toBeTruthy();
    const listed = screen.getAllByRole('listitem').map((li) => li.querySelector('strong')!.textContent);
    expect(listed).toEqual([4, 3, 2, 1].map((n) => t('hist.version', { n })));
    expect(screen.queryByRole('button', { name: t('hist.older') })).toBeNull();
    expect(server.to('GET /api/dashboards/sales/versions').map((r) => r.query.get('before'))).toEqual([null, '3']);
  });
});
