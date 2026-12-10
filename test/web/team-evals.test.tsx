import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import { TeamEvals } from '../../web/src/pages/TeamEvals';
import { ConfirmHost } from '../../web/src/ui';
import { fakeServer } from './fake-server';

/** A team lead tries a model on the team's reference questions and reads how it did. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const result = (question: string, passed: boolean) => ({
  question,
  attempt: 1,
  passed,
  checks: { answered: passed, cited: true, no_error: true, within_budget: true },
  figures: passed ? 1 : 0,
  usd: 0.12,
  steps: 4,
  seconds: 30,
  conversation_id: 'c1',
});

describe('TeamEvals', () => {
  it('says what a run costs before it starts, starts it, and shows how each answer did', async () => {
    const server = fakeServer({
      'GET /api/admin/teams/demo/spain/evals': () => ({
        cases: 2,
        max_usd_per_question: 0.5,
        max_repeats: 3,
        models: [
          { id: 'm1', label: 'Claude Opus 5.5', provider: 'Anthropic' },
          { id: 'm2', label: 'Local Llama', provider: 'Local' },
        ],
        runs: [
          {
            id: 'r1',
            model: 'claude-opus-5-5',
            label: 'Claude Opus 5.5',
            repeats: 1,
            cases: 2,
            started_at: '2026-12-09T10:00:00Z',
            finished_at: '2026-12-09T10:05:00Z',
            passed: 1,
            usd: 0.24,
            results: [result('Which campaign sells most?', true), result('Why did returns grow?', false)],
          },
        ],
      }),
      'POST /api/admin/teams/demo/spain/evals': () => ({ id: 'r2', cases: 2, max_usd: 2 }),
    });
    render(
      <>
        <TeamEvals team="demo/spain" />
        <ConfirmHost />
      </>,
    );
    const user = userEvent.setup({ delay: null });
    await user.selectOptions(await screen.findByRole('combobox', { name: t('eval.model') }), 'm2');
    await user.selectOptions(screen.getByRole('combobox', { name: t('eval.repeats') }), '2');
    expect(screen.getByText(t('eval.cost', { n: 4, max: '$2.00' }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('eval.start') }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: t('eval.start') }));
    await waitFor(() => expect(server.to('POST /api/admin/teams/demo/spain/evals')).toHaveLength(1));
    expect(server.to('POST /api/admin/teams/demo/spain/evals')[0]!.body).toEqual({ model_id: 'm2', repeats: 2 });

    expect(screen.getByText(t('eval.passedOf', { passed: 1, total: 2 }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('eval.details') }));
    expect(screen.getByText(t('eval.check.answered'), { exact: false })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: t('eval.open') })[0]!.getAttribute('href')).toBe('/analysis?chat=c1');
  });

  it('tells a team without reference questions how to get some', async () => {
    fakeServer({ 'GET /api/admin/teams/demo/spain/evals': () => ({ cases: 0, max_usd_per_question: 0.5, max_repeats: 3, models: [], runs: [] }) });
    render(<TeamEvals team="demo/spain" />);
    await screen.findByText(t('eval.noCases'));
    expect(screen.queryByRole('button', { name: t('eval.start') })).toBeNull();
  });
});
