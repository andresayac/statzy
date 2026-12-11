import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Dashboard, FrameSelection } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { SelectionCard } from '../../web/src/pages/SelectionCard';

/** "Explain this change" on a key figure that shows one: a question for the assistant, written for the person to send. */

const board = {
  name: 'sales',
  locale: 'en-US',
  doc: { data: { totals: { dataset: 'totals' } }, filters: [{ name: 'channel', label: 'Channel', type: 'list', options: { data: 'channels', column: 'channel' } }] },
  version: { kind: 'draft', number: 1 },
} as unknown as Dashboard;

const select = (over: Partial<FrameSelection>): FrameSelection => ({ node: 1, block: 'Summary', tag: 'pt-kpi', text: 'Revenue $77,472 ▲ 5.0% vs previous period', rows: [], sources: ['totals'], attributes: {}, path: [], ...over });

const card = (selection: FrameSelection, onExplain = vi.fn()) => {
  render(
    <SelectionCard selection={selection} dashboard={board} data={null} canAsk onAsk={() => undefined} onExplain={onExplain} onClear={() => undefined} onPath={() => undefined} onSelectAnother={() => undefined} />,
  );
  return onExplain;
};

describe('explaining a change', () => {
  it('asks why a figure that compares moved, by the page’s list filters', async () => {
    const asked = card(select({ attributes: { label: 'Revenue', compare: 'revenue_prev' } }));
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: t('sel.explain') }));
    expect(asked).toHaveBeenCalledWith(t('sel.explainQuestion', { figure: 'Revenue', shown: 'Revenue $77,472 ▲ 5.0% vs previous period', by: 'Channel' }));
  });

  it('is not offered on a figure without a change', () => {
    card(select({ attributes: { label: 'Margin' } }));
    expect(screen.queryByRole('button', { name: t('sel.explain') })).toBeNull();
    expect(screen.getByRole('button', { name: t('sel.ask') })).toBeTruthy();
  });
});
