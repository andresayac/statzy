import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnalysisAnswer as Answer } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { AnalysisAnswer } from '../../web/src/pages/AnalysisAnswer';
import { answerToMarkdown, fileName, toCsv } from '../../web/src/pages/chat/export';
import { fakeServer } from './fake-server';

/** An answer taken out of the chat, and the questions it suggests asking next. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const answer: Answer = {
  conclusion: 'Sales fell in March because of the North.',
  findings: [{ text: 'North sold 30 % less.', confidence: 'confirmed', evidence: ['E1'] }],
  ruled_out: [{ explanation: 'A data gap', why: 'Every day has rows.', evidence: ['E2'] }],
  unverified: ['Prices are not in the data.'],
  next_step: 'Compare North with last year.',
  follow_ups: ['Which products fell most in the North?', 'Did returns grow?'],
  visuals: [],
};

describe('exporting an answer', () => {
  it('writes an analysis as markdown, with each finding’s confidence and evidence', () => {
    const md = answerToMarkdown(answer);
    expect(md.split('\n')[0]).toBe('Sales fell in March because of the North.');
    expect(md).toContain(`## ${t('ana.findings')}`);
    expect(md).toContain(`- **${t('ana.confidence.confirmed')}**: North sold 30 % less. (E1)`);
    expect(md).toContain('- **A data gap** Every day has rows. (E2)');
    expect(md).toContain(`## ${t('ana.nextStep')}\n\nCompare North with last year.`);
  });

  it('writes rows as CSV as every other download does, quoting what needs it, and names files plainly', () => {
    expect(toCsv([{ name: 'region' }, { name: 'note' }], [['North', 'a, b'], ['South', 'say "hi"'], ['East', null]], 'en-US')).toBe(
      '\uFEFFregion,note\r\nNorth,"a, b"\r\nSouth,"say ""hi"""\r\nEast,\r\n',
    );
    // A cell from the team's data that starts like a formula stays text; where decimals take a comma, so do the separators.
    expect(toCsv([{ name: 'name' }, { name: 'sales' }], [['=HYPERLINK("http://x")', 1.5]], 'es-ES')).toBe('\uFEFFname;sales\r\n"\'=HYPERLINK(""http://x"")";1,5\r\n');
    expect(fileName('¿Por qué cayeron las ventas?', 'md')).toBe('Por-que-cayeron-las-ventas.md');
    expect(fileName('???', 'csv')).toBe('answer.csv');
  });
});

describe('an analysis answer', () => {
  it('puts its next step and the questions it suggests in the box, and copies itself', async () => {
    fakeServer({});
    const onAsk = vi.fn();
    render(<AnalysisAnswer answer={answer} conversation="c1" onEvidence={vi.fn()} onAsk={onAsk} />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('ana.askThis') }));
    expect(onAsk).toHaveBeenLastCalledWith('Compare North with last year.');
    await user.click(screen.getByRole('button', { name: 'Did returns grow?' }));
    expect(onAsk).toHaveBeenLastCalledWith('Did returns grow?');
    // user-event stands in for the clipboard, which browsers give only to secure pages.
    vi.stubGlobal('isSecureContext', true);
    await user.click(screen.getByRole('button', { name: t('chat.copyAnswer') }));
    expect(await navigator.clipboard.readText()).toBe(answerToMarkdown(answer));
  });

  it('suggests nothing to someone reading another member’s investigation', () => {
    fakeServer({});
    render(<AnalysisAnswer answer={answer} conversation="c1" onEvidence={vi.fn()} onAsk={vi.fn()} readOnly />);
    expect(screen.queryByRole('button', { name: t('ana.askThis') })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Did returns grow?' })).toBeNull();
  });
});
