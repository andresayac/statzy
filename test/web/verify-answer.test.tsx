import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import { VerifyAnswer } from '../../web/src/pages/chat/VerifyAnswer';
import { fakeServer } from './fake-server';

/** A lead verifies a reference answer: picks the figures it must give again from its evidence, with a tolerance. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const candidates = [
  { evidence: 'E1', row: 0, column: 'sales', label: 'campaign_6 · sales', value: 60 },
  { evidence: 'E1', row: 0, column: 'revenue', label: 'campaign_6 · revenue', value: 1250.5 },
  { evidence: 'E2', row: 0, column: 'share', label: 'campaign_6 · share', value: 0.25 },
];

describe('verifying an answer', () => {
  it('picks figures from the evidence, names them, sets their tolerance and saves them', async () => {
    const onSaved = vi.fn(async () => undefined);
    const server = fakeServer({
      'GET /api/chat/c1/figures': () => ({ candidates, expected: [], question: 'Top campaign in October 2026?', names_period: true }),
      'PUT /api/chat/c1/expected': (req) => ({ expected: (req.body as { figures: unknown[] }).figures }),
    });
    render(<VerifyAnswer conversation="c1" onSaved={onSaved} />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('checkbox', { name: /campaign_6 · sales/ }));
    await user.type(screen.getByRole('searchbox', { name: t('verify.search') }), 'revenue');
    expect(screen.queryByRole('checkbox', { name: /share/ })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: /campaign_6 · revenue/ }));
    const name = screen.getByLabelText(t('verify.name', { n: 2 }));
    await user.clear(name);
    await user.type(name, 'Revenue of the top campaign');
    const tolerance = screen.getByLabelText(t('verify.tolerance', { name: 'Revenue of the top campaign' }));
    await user.clear(tolerance);
    await user.type(tolerance, '0.5');
    // The question names October 2026: the fixed period is ticked already.
    expect((screen.getByRole('checkbox', { name: t('verify.fixed') }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: t('verify.save') }));
    await waitFor(() =>
      expect(server.to('PUT /api/chat/c1/expected')[0]?.body).toEqual({
        figures: [
          { label: 'campaign_6 · sales', value: 60, tolerance: 1 },
          { label: 'Revenue of the top campaign', value: 1250.5, tolerance: 0.5 },
        ],
        fixed_period: true,
      }),
    );
    expect(onSaved).toHaveBeenCalled();
  });

  it('warns when the question names no period, and saves only once the lead says it does', async () => {
    fakeServer({ 'GET /api/chat/c1/figures': () => ({ candidates, expected: [], question: 'Top campaign last month?', names_period: false }) });
    render(<VerifyAnswer conversation="c1" onSaved={async () => undefined} />);
    expect(await screen.findByText(t('verify.noPeriod'))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('checkbox', { name: /campaign_6 · sales/ }));
    expect((screen.getByRole('button', { name: t('verify.save') }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: t('verify.fixed') }));
    expect((screen.getByRole('button', { name: t('verify.save') }) as HTMLButtonElement).disabled).toBe(false);
  });
});
