import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import { ActionCard } from '../../web/src/pages/ActionCard';
import { AssistantNotes } from '../../web/src/pages/chat/AssistantNotes';
import { fakeServer } from './fake-server';

/** Memory with consent: a person's notes for the assistant, and the card of a note it proposes. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a person's notes", () => {
  it('are written in their words, counted, and saved', async () => {
    const server = fakeServer({
      'GET /api/assistant/notes': () => ({ notes: { text: 'I follow the North region.', updated_at: new Date().toISOString() }, max: 2000 }),
      'PUT /api/assistant/notes': (req) => ({ notes: { text: (req.body as { text: string }).text, updated_at: new Date().toISOString() } }),
    });
    const done = vi.fn();
    render(<AssistantNotes onDone={done} />);
    const box = (await screen.findByLabelText(t('notes.title'))) as HTMLTextAreaElement;
    expect(box.value).toBe('I follow the North region.');
    expect((screen.getByRole('button', { name: t('notes.save') }) as HTMLButtonElement).disabled).toBe(true);
    const user = userEvent.setup({ delay: null });
    await user.type(box, ' Short answers.');
    expect(screen.getByText(new RegExp(t('notes.count', { n: 41, max: 2000 })))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('notes.save') }));
    await waitFor(() => expect(server.to('PUT /api/assistant/notes')[0]?.body).toEqual({ text: 'I follow the North region. Short answers.' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
  });
});

describe('a note the assistant proposes', () => {
  const action = (args: Record<string, unknown>) => ({
    id: 'a1',
    app: 'statzy',
    tool: 'remember',
    title: null,
    args,
    status: 'pending' as const,
    result: null,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    decided_at: null,
  });

  it('says what it would keep, and for whom, before anything is kept', () => {
    render(<ActionCard conversation="c1" action={action({ scope: 'team', text: 'Returns never count as sales.', guide: 'sales-rules', why: 'Said by Luis.' }) as never} />);
    expect(screen.getByText(t('action.platform.asks.memory'))).toBeTruthy();
    expect(screen.getByText(t('action.platform.notYetMemory'))).toBeTruthy();
    expect(screen.getByText(t('action.arg.memoryTeam'))).toBeTruthy();
    expect(screen.getByText('Returns never count as sales.')).toBeTruthy();
    expect(screen.getByText('sales-rules')).toBeTruthy();
  });

  it('for the person, says it goes with their next conversations', () => {
    render(<ActionCard conversation="c1" action={action({ scope: 'me', text: 'Amounts without decimals.' }) as never} />);
    expect(screen.getByText(t('action.arg.memoryMe'))).toBeTruthy();
  });
});
