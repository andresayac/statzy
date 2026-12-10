import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ConversationListItem } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { ConversationList } from '../../web/src/pages/chat/ConversationList';
import { conversationHref } from '../../web/src/pages/chat/links';
import { ConfirmHost } from '../../web/src/ui';
import { fakeServer } from './fake-server';

/** The person's conversations: found, opened, renamed, pinned and deleted from one list. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const now = Date.now();
const item = (id: string, title: string, minutesAgo: number, over: Partial<ConversationListItem> = {}): ConversationListItem => ({
  id,
  title,
  dashboard: null,
  mode: 'analysis',
  updated_at: new Date(now - minutesAgo * 60_000).toISOString(),
  pinned: false,
  shared: false,
  running: false,
  forked: false,
  ...over,
});

describe('ConversationList', () => {
  it('groups pinned ones first, then by day, finds by words and loads older ones', async () => {
    const server = fakeServer({
      'GET /api/chat': (r) =>
        r.query.get('before')
          ? { conversations: [item('c9', 'Stock in May', 60 * 24 * 40)], next: null }
          : r.query.get('q')
            ? { conversations: [item('c2', 'Returns by region', 30)], next: null }
            : {
                conversations: [item('c1', 'Weekly sales', 60 * 24 * 3, { pinned: true }), item('c2', 'Returns by region', 30, { running: true }), item('c3', 'Margins', 60 * 24 * 20)],
                next: 'cursor-1',
              },
    });
    const onOpen = vi.fn();
    render(<ConversationList mode="analysis" current="c2" onOpen={onOpen} />);
    const pinned = await screen.findByRole('region', { name: t('conv.pinned') });
    expect(within(pinned).getByText('Weekly sales')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: t('conv.today') })).getByText('Returns by region')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: t('conv.older') })).getByText('Margins')).toBeTruthy();
    expect(server.requests[0]!.query.get('mode')).toBe('analysis');
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('conv.more') }));
    await screen.findByText('Stock in May');
    expect(server.to('GET /api/chat').at(-1)!.query.get('before')).toBe('cursor-1');
    await user.click(screen.getByText('Margins'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'c3' }));
    await user.type(screen.getByRole('searchbox', { name: t('conv.search') }), 'region');
    await waitFor(() => expect(screen.queryByText('Margins')).toBeNull());
    expect(server.to('GET /api/chat').at(-1)!.query.get('q')).toBe('region');
  });

  it('renames, pins and deletes a conversation from its row', async () => {
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [item('c1', 'Weekly sales', 10), item('c2', 'Margins', 20)], next: null }),
      'PATCH /api/chat/c1': (r) => ({ ok: true, ...(r.body as object) }),
      'PATCH /api/chat/c2': (r) => ({ ok: true, ...(r.body as object) }),
      'DELETE /api/chat/c2': () => ({ ok: true }),
    });
    const onRemoved = vi.fn();
    render(
      <>
        <ConversationList current={null} onOpen={vi.fn()} onRemoved={onRemoved} />
        <ConfirmHost />
      </>,
    );
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('conv.rename', { title: 'Weekly sales' }) }));
    const field = screen.getByRole('textbox', { name: t('conv.renameTo', { title: 'Weekly sales' }) });
    await user.clear(field);
    await user.type(field, 'Sales by week{Enter}');
    await screen.findByText('Sales by week');
    expect(server.to('PATCH /api/chat/c1')[0]!.body).toEqual({ title: 'Sales by week' });

    await user.click(screen.getByRole('button', { name: t('conv.pin', { title: 'Margins' }) }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: t('conv.pinned') })).getByText('Margins')).toBeTruthy());
    expect(server.to('PATCH /api/chat/c2')[0]!.body).toEqual({ pinned: true });

    await user.click(screen.getByRole('button', { name: t('conv.remove', { title: 'Margins' }) }));
    expect(screen.getByRole('alertdialog').textContent).toContain(t('conv.confirmRemove', { title: 'Margins' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: t('common.delete') }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith('c2'));
    expect(screen.queryByText('Margins')).toBeNull();
  });
});

describe('conversationHref', () => {
  it('opens each conversation where it belongs', () => {
    expect(conversationHref({ id: 'a 1', mode: 'analysis', dashboard: 'sales' })).toBe('/analysis?chat=a%201');
    expect(conversationHref({ id: 'b', mode: 'build', dashboard: 'sales' })).toBe('/d/sales?version=draft&chat=b');
    expect(conversationHref({ id: 'c', mode: 'create', dashboard: null })).toBe('/new?chat=c');
    expect(conversationHref({ id: 'd', mode: 'build', dashboard: null })).toBe('/assistant?chat=d');
  });
});
