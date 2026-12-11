import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mcpSource from '../../src/mcp.ts?raw';
import { NOTICE_CODES } from '../../src/shared/chat';
import type { AiUsage, ChatChange } from '../../web/src/api';
import { loadLanguage, setLanguage, t } from '../../web/src/i18n';
import { en } from '../../web/src/locales/en';
import { es, errorsEs } from '../../web/src/locales/es';
import { noticeText } from '../../web/src/notices';
import { ChatPanel, TOOL_KEYS, toolLabel } from '../../web/src/pages/ChatPanel';
import { eventStream, Fail, fakeServer, type Request } from './fake-server';

/**
 * The assistant's chat: what it makes of the events the server streams while
 * it answers (text, steps, notices, errors, usage, changes), in the person's language.
 */

afterEach(() => {
  setLanguage('en');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('toolLabel', () => {
  /** The platform's tools, as the server registers them. */
  const serverTools = [...mcpSource.matchAll(/registerTool\(\s*'(\w+)'/g)].map((m) => m[1]!);

  it('has words of its own, in every language, for each tool the server offers', async () => {
    expect(serverTools.length).toBeGreaterThan(20);
    expect(serverTools.filter((name) => !TOOL_KEYS.has(name))).toEqual([]);
    for (const name of serverTools) expect(toolLabel(name)).not.toBe(name);
    await loadLanguage('es');
    setLanguage('es');
    for (const name of serverTools) expect(es[`chat.tool.${name}` as keyof typeof es]).toBeTruthy();
    setLanguage('en');
  });
});

describe('noticeText', () => {
  /** The notice codes the server sends, as its NoticeCode type lists them. */
  const serverCodes = [...NOTICE_CODES];

  it('has a text of its own, in every language, for each notice the server sends', async () => {
    expect(serverCodes).toContain('model_changed');
    for (const code of serverCodes) expect(noticeText(code, 'SERVER')).toBe(en[`chat.notice.${code}` as keyof typeof en]);
    await loadLanguage('es');
    setLanguage('es');
    for (const code of serverCodes) expect(noticeText(code, 'SERVER')).toBe(es[`chat.notice.${code}` as keyof typeof es]);
  });

  it('shows a notice it does not know yet as the server wrote it', () => {
    expect(noticeText('brand_new', 'A newer server says this.')).toBe('A newer server says this.');
    expect(noticeText('constructor', 'Odd code')).toBe('Odd code');
  });
});

describe('ChatPanel', () => {
  const usage: AiUsage = { enabled: true, used_usd: 1, limit_usd: 10, default_limit: true };

  function setup(answer: (r: Request) => unknown, more: Partial<Parameters<typeof ChatPanel>[0]> = {}) {
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [] }),
      'POST /api/chat': () => ({ id: 'c1' }),
      'POST /api/chat/c1/messages': answer,
    });
    const onChange = vi.fn<(change: ChatChange & { undone?: boolean }) => void>();
    render(<ChatPanel dashboard="sales" usage={usage} context={() => ({ dashboard: 'sales', version: 'draft' })} onChange={onChange} {...more} />);
    return { server, onChange };
  }

  async function ask(text: string) {
    const user = userEvent.setup({ delay: null });
    await user.type(screen.getByRole('textbox'), text);
    await user.click(screen.getByRole('button', { name: t('chat.send') }));
    return user;
  }

  const log = () => screen.getByRole('log');

  it('offers the models the organization lets people choose, and starts the conversation on the one chosen', async () => {
    const server = fakeServer({
      'GET /api/ai/models': () => ({
        models: [
          { id: 'm1', label: 'Claude Opus 5.5', provider: 'Anthropic' },
          { id: 'm3', label: 'Local Llama', provider: 'Local' },
        ],
        defaults: { build: { id: 'm1', label: 'Claude Opus 5.5', provider: 'Anthropic' } },
      }),
      'GET /api/chat': () => ({ conversations: [] }),
      'POST /api/chat': () => ({ id: 'c1' }),
      'POST /api/chat/c1/messages': () => eventStream([{ type: 'turn', turn: 1, conversation: 'c1' }, { type: 'done', turn: 1 }]),
      'PATCH /api/chat/c1': () => ({ ok: true, model_id: null }),
    });
    render(<ChatPanel dashboard="sales" usage={usage} context={() => ({ dashboard: 'sales', version: 'draft' })} />);
    const picker = (await screen.findByRole('combobox', { name: t('chat.model') })) as HTMLSelectElement;
    // "Default" follows the model of the task; the offered ones follow.
    expect([...picker.options].map((o) => o.textContent)).toEqual([t('chat.model.default', { model: 'Claude Opus 5.5' }), 'Claude Opus 5.5', 'Local Llama']);
    const user = userEvent.setup({ delay: null });
    await user.selectOptions(picker, 'm3');
    await ask('Hello');
    await waitFor(() => expect(server.to('POST /api/chat/c1/messages')).toHaveLength(1));
    expect(server.to('POST /api/chat')[0]!.body).toEqual({ dashboard: 'sales', mode: 'build', model_id: 'm3' });
    // Back to the default, for the conversation's next turns.
    await user.selectOptions(picker, '');
    await waitFor(() => expect(server.to('PATCH /api/chat/c1')).toHaveLength(1));
    expect(server.to('PATCH /api/chat/c1')[0]!.body).toEqual({ model_id: null });
  });

  it('attaches files with the clip or by pasting, sends them with the message, and takes back one removed', async () => {
    let n = 0;
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'POST /api/chat': () => ({ id: 'c1' }),
      'POST /api/chat/c1/files': (r) => ({ id: `f${++n}`, name: r.query.get('name'), kind: (r.query.get('name') ?? '').endsWith('.png') ? 'image' : 'text', size: 10 }),
      'DELETE /api/chat/c1/files/f2': () => ({ ok: true }),
      'POST /api/chat/c1/messages': () => eventStream([{ type: 'turn', turn: 1, conversation: 'c1' }, { type: 'done', turn: 1 }]),
    });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => undefined }));
    const { container } = render(<ChatPanel dashboard="sales" usage={usage} context={() => ({})} />);
    const user = userEvent.setup({ delay: null });
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    await user.upload(input, new File(['region,sales'], 'sales.csv', { type: 'text/csv' }));
    // The conversation is made for the first file, once.
    await waitFor(() => expect(server.to('POST /api/chat/c1/files')).toHaveLength(1));
    expect(server.to('POST /api/chat')).toHaveLength(1);
    // A pasted screenshot, then taken out again.
    await user.click(screen.getByRole('textbox'));
    await user.paste({ files: [new File(['png'], 'shot.png', { type: 'image/png' })] } as unknown as DataTransfer);
    await waitFor(() => expect(server.to('POST /api/chat/c1/files')).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: t('attach.remove', { name: 'shot.png' }) }));
    await waitFor(() => expect(server.to('DELETE /api/chat/c1/files/f2')).toHaveLength(1));
    // Too large is said at once, and nothing is uploaded.
    const big = new File([new Uint8Array(6 * 1024 * 1024)], 'huge.png', { type: 'image/png' });
    await user.upload(input, big);
    expect(screen.getByText(t('attach.tooLarge', { max: '5 MB' }))).toBeTruthy();
    expect(server.to('POST /api/chat/c1/files')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: t('attach.remove', { name: 'huge.png' }) }));
    await ask('What does this file say?');
    await waitFor(() => expect(server.to('POST /api/chat/c1/messages')).toHaveLength(1));
    expect(server.to('POST /api/chat/c1/messages')[0]!.body).toMatchObject({ text: 'What does this file say?', files: ['f1'] });
    expect(within(log()).getByText('sales.csv')).toBeTruthy();
    // The tray is empty again, for the next message.
    expect(screen.queryByRole('list', { name: t('attach.title') })).toBeNull();
  });

  it('offers to continue an answer that broke off after keeping something, and to try again one that kept nothing', async () => {
    const answers = [
      [{ type: 'turn', turn: 1, conversation: 'c1' }, { type: 'text', delta: 'Half' }, { type: 'error', code: 'ai.overloaded', message: 'Busy.' }, { type: 'done', turn: 1, stored: true }],
      [{ type: 'turn', turn: 2, conversation: 'c1' }, { type: 'error', code: 'ai.overloaded', message: 'Busy.' }, { type: 'done', turn: 2, stored: false }],
      [{ type: 'turn', turn: 2, conversation: 'c1' }, { type: 'text', delta: 'Done.' }, { type: 'done', turn: 2, stored: true }],
    ];
    const { server } = setup(() => eventStream(answers.shift()!));
    await ask('Why did sales drop?');
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('chat.retry.continue') }));
    await waitFor(() => expect(server.to('POST /api/chat/c1/messages')).toHaveLength(2));
    expect(server.to('POST /api/chat/c1/messages')[1]!.body).toMatchObject({ text: t('chat.retry.continueText') });
    await user.click(await screen.findByRole('button', { name: t('chat.retry.again') }));
    await waitFor(() => expect(server.to('POST /api/chat/c1/messages')).toHaveLength(3));
    expect(server.to('POST /api/chat/c1/messages')[2]!.body).toMatchObject({ text: t('chat.retry.continueText') });
    await screen.findByText('Done.');
    expect(screen.queryByRole('button', { name: t('chat.retry.again') })).toBeNull();
  });

  it('keeps one message written while the assistant answers and sends it after; Escape stops, the up arrow brings back the last one', async () => {
    let finish: (() => void) | null = null;
    const slow = () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const enc = new TextEncoder();
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'turn', turn: 1, conversation: 'c1' })}\n\n`));
          finish = () => {
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'done', turn: 1, stored: true })}\n\n`));
            controller.close();
          };
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    };
    let n = 0;
    const { server } = setup(() => (++n === 1 ? slow() : eventStream([{ type: 'turn', turn: 2, conversation: 'c1' }, { type: 'done', turn: 2, stored: true }])));
    await ask('First question');
    await waitFor(() => expect(finish).not.toBeNull());
    const user = userEvent.setup({ delay: null });
    await user.type(screen.getByRole('textbox'), 'Second question{Enter}');
    expect(screen.getByText('Second question', { selector: 'q' })).toBeTruthy();
    expect(server.to('POST /api/chat/c1/messages')).toHaveLength(1);
    finish!();
    await waitFor(() => expect(server.to('POST /api/chat/c1/messages')).toHaveLength(2));
    expect(server.to('POST /api/chat/c1/messages')[1]!.body).toMatchObject({ text: 'Second question' });
    // The up arrow in an empty box brings back the last message sent.
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{ArrowUp}');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Second question');
  });

  it('branches an analysis to change a question, or to ask the last one again', async () => {
    const answer = { conclusion: 'The North fell.', findings: [], ruled_out: [], unverified: [], next_step: '', visuals: [] };
    const conversation = (id: string, items: unknown[]) => ({ id, title: 'Sales', mode: 'analysis', dashboard: null, running: false, items });
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'GET /api/chat/c7': () => conversation('c7', [{ kind: 'user', turn: 1, text: 'Why did sales drop?' }, { kind: 'analysis', turn: 1, answer }]),
      'POST /api/chat/c7/fork': (r) => ({ id: (r.body as { before_turn: number }).before_turn === 1 ? 'c8' : 'c9' }),
      'GET /api/chat/c8': () => conversation('c8', []),
      'POST /api/chat/c8/messages': () => eventStream([{ type: 'turn', turn: 1, conversation: 'c8' }, { type: 'done', turn: 1, stored: true }]),
    });
    render(<ChatPanel conversation="c7" usage={usage} context={() => ({})} mode="analysis" />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('chat.fork.edit') }));
    await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Why did sales drop?'));
    expect(server.to('POST /api/chat/c7/fork')[0]!.body).toEqual({ before_turn: 1 });
    expect(server.to('GET /api/chat/c8')).toHaveLength(1);
    // Sent from the box, the changed question goes to the copy.
    await user.clear(screen.getByRole('textbox'));
    await ask('Why did sales drop in the North?');
    await waitFor(() => expect(server.to('POST /api/chat/c8/messages')).toHaveLength(1));
    expect(server.to('POST /api/chat/c8/messages')[0]!.body).toMatchObject({ text: 'Why did sales drop in the North?' });
  });

  it('asks the last question of an analysis again in a branch', async () => {
    const answer = { conclusion: 'The North fell.', findings: [], ruled_out: [], unverified: [], next_step: '', visuals: [] };
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'GET /api/chat/c7': () => ({ id: 'c7', title: 'Sales', mode: 'analysis', dashboard: null, running: false, items: [{ kind: 'user', turn: 1, text: 'Why did sales drop?' }, { kind: 'analysis', turn: 1, answer }] }),
      'POST /api/chat/c7/fork': () => ({ id: 'c9' }),
      'GET /api/chat/c9': () => ({ id: 'c9', title: 'Sales', mode: 'analysis', dashboard: null, running: false, items: [] }),
      'POST /api/chat/c9/messages': () => eventStream([{ type: 'turn', turn: 1, conversation: 'c9' }, { type: 'done', turn: 1, stored: true }]),
    });
    render(<ChatPanel conversation="c7" usage={usage} context={() => ({})} mode="analysis" />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('chat.fork.again') }));
    await waitFor(() => expect(server.to('POST /api/chat/c9/messages')).toHaveLength(1));
    expect(server.to('POST /api/chat/c9/messages')[0]!.body).toMatchObject({ text: 'Why did sales drop?' });
  });

  it('shows again, after a reload, what each turn said and when it was asked', async () => {
    fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'GET /api/chat/c7': () => ({
        id: 'c7',
        title: 'Sales',
        mode: 'build',
        dashboard: null,
        running: false,
        items: [
          { kind: 'user', turn: 1, text: 'Why is this low?', at: '2026-12-09T10:00:00Z', about: 'Sales chart', model: 'claude-opus-5-5' },
          { kind: 'text', turn: 1, text: 'Half an answer' },
          { kind: 'notice', turn: 1, code: 'stopped', message: 'Stopped.' },
          { kind: 'error', turn: 1, code: 'ai.overloaded', message: 'The API is overloaded.' },
        ],
      }),
    });
    render(<ChatPanel conversation="c7" usage={usage} context={() => ({})} />);
    await waitFor(() => expect(within(log()).getByText(en['chat.notice.stopped'])).toBeTruthy());
    expect(within(log()).getByText(t('chat.about', { what: 'Sales chart' }))).toBeTruthy();
    const bubble = within(log()).getByText('Why is this low?').closest('.chat-user')!;
    expect(bubble.getAttribute('title')).toContain('claude-opus-5-5');
    expect(log().textContent).toContain('The API is overloaded.');
  });

  it('shows no model picker when there is nothing to choose', async () => {
    fakeServer({
      'GET /api/ai/models': () => ({ models: [{ id: 'm1', label: 'Claude Opus 5.5', provider: 'Anthropic' }], defaults: { build: { id: 'm1', label: 'Claude Opus 5.5', provider: 'Anthropic' } } }),
      'GET /api/chat': () => ({ conversations: [] }),
    });
    render(<ChatPanel dashboard="sales" usage={usage} context={() => ({})} />);
    await screen.findByRole('textbox');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('combobox', { name: t('chat.model') })).toBeNull();
  });

  it('draws the answer as it streams: text, steps, notices, errors and the month usage', async () => {
    const { server } = setup(() =>
      eventStream([
        { type: 'turn', turn: 1, conversation: 'c1' },
        { type: 'tool', id: 't1', name: 'run_query' },
        { type: 'tool', id: 't2', name: 'submit_analysis' },
        { type: 'tool_done', id: 't1', ok: true },
        { type: 'block', kind: 'text' },
        { type: 'text', delta: 'Sales fell ' },
        { type: 'text', delta: 'in **March**.' },
        { type: 'notice', code: 'fallback', message: 'Another model answered this request after the first one declined it.' },
        { type: 'notice', code: 'brand_new', message: 'A notice from a newer server.' },
        { type: 'usage', used_usd: 2.5, limit_usd: 10 },
        { type: 'error', code: 'ai.rate_limited', message: 'The API is limiting requests for this key. Try again in a minute.' },
        { type: 'done', turn: 1 },
      ]),
    );
    await ask('Why did sales drop?');
    await waitFor(() => expect(within(log()).getByText('March')).toBeTruthy());
    // The message went with where the person is, and the language of the interface.
    expect(server.to('POST /api/chat')[0]!.body).toEqual({ dashboard: 'sales', mode: 'build' });
    expect(server.to('POST /api/chat/c1/messages')[0]!.body).toEqual({ text: 'Why did sales drop?', context: { dashboard: 'sales', version: 'draft', language: 'en' } });
    expect(within(log()).getByText('Why did sales drop?')).toBeTruthy();
    expect(log().querySelector('p')!.textContent).toBe('Sales fell in March.');
    expect(within(log()).getByText(t('chat.steps.one', { n: 1 }))).toBeTruthy();
    expect(within(log()).getByText(t('chat.tool.run_query'))).toBeTruthy();
    expect(within(log()).queryByText('submit_analysis')).toBeNull();
    const notices = within(log())
      .getAllByRole('status')
      .map((n) => n.textContent);
    expect(notices).toEqual([en['chat.notice.fallback'], 'A notice from a newer server.']);
    expect(within(log()).getByText('The API is limiting requests for this key. Try again in a minute.')).toBeTruthy();
    expect(screen.getByText(t('chat.usage', { used: '$2.50', limit: '$10' }))).toBeTruthy();
    // The box is empty again, for the next message.
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  });

  it('shows what the assistant saw when it looked at the dashboard, each picture opening full size', async () => {
    setup(() =>
      eventStream([
        { type: 'turn', turn: 1, conversation: 'c1' },
        { type: 'tool', id: 't1', name: 'view_dashboard' },
        { type: 'tool_done', id: 't1', ok: true, images: ['f1', 'f2'] },
        { type: 'block', kind: 'text' },
        { type: 'text', delta: 'The chart is cut on the right; I widened it.' },
        { type: 'done', turn: 1 },
      ]),
    );
    await ask('Does it look right?');
    await waitFor(() => expect(within(log()).getByText(t('chat.tool.view_dashboard'))).toBeTruthy());
    const pictures = within(log()).getAllByRole('link', { name: /What the assistant saw/ });
    expect(pictures.map((a) => [a.getAttribute('href'), a.getAttribute('aria-label')])).toEqual([
      ['/api/chat/c1/files/f1', t('chat.picture', { n: 1, total: 2 })],
      ['/api/chat/c1/files/f2', t('chat.picture', { n: 2, total: 2 })],
    ]);
    expect(pictures[0]!.getAttribute('target')).toBe('_blank');
    expect(pictures[0]!.querySelector('img')!.getAttribute('src')).toBe('/api/chat/c1/files/f1');
  });

  it('shows notices and errors in Spanish when the interface is in Spanish', async () => {
    await loadLanguage('es');
    setLanguage('es');
    setup(() =>
      eventStream([
        { type: 'turn', turn: 1, conversation: 'c1' },
        { type: 'notice', code: 'long_conversation', message: 'This conversation is getting long.' },
        { type: 'error', code: 'ai.rate_limited', message: 'The API is limiting requests for this key.' },
        { type: 'done', turn: 1 },
      ]),
    );
    await ask('¿Por qué?');
    await waitFor(() => expect(within(log()).getByText(es['chat.notice.long_conversation'])).toBeTruthy());
    expect(within(log()).getByText(errorsEs['ai.rate_limited']!)).toBeTruthy();
  });

  it('tells the page about each change the assistant saved, shows the latest of a turn, and undoes it', async () => {
    const blocks = { added: ['chart'], changed: [], removed: [], settings: false };
    const { onChange, server } = setup(() =>
      eventStream([
        { type: 'turn', turn: 1, conversation: 'c1' },
        { type: 'change', dashboard: 'sales', title: 'Sales', from: 2, to: 3, blocks },
        { type: 'change', dashboard: 'sales', title: 'Sales', from: 2, to: 4, blocks },
        { type: 'done', turn: 1 },
      ]),
    );
    server.routes['POST /api/chat/c1/undo'] = () => ({ dashboard: 'sales', version: 5 });
    const user = await ask('Add a chart');
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    expect(onChange.mock.calls.map((c) => [c[0].from, c[0].to])).toEqual([
      [2, 3],
      [2, 4],
    ]);
    // One card for the turn: its latest draft.
    expect(within(log()).getAllByText(t('chat.change.title', { title: 'Sales' }))).toHaveLength(1);
    expect(within(log()).getByText(t('chat.change.versions', { from: 2, to: 4 }))).toBeTruthy();
    await user.click(within(log()).getByRole('button', { name: t('chat.change.undo') }));
    await waitFor(() => expect(within(log()).getByText(t('chat.change.undoneTitle', { title: 'Sales' }))).toBeTruthy());
    expect(server.to('POST /api/chat/c1/undo')[0]!.body).toEqual({ turn: 1, dashboard: 'sales' });
    expect(onChange).toHaveBeenLastCalledWith({ dashboard: 'sales', title: 'Sales', from: 2, to: 5, blocks, undone: true });
    expect(within(log()).queryByRole('button', { name: t('chat.change.undo') })).toBeNull();
  });

  it('puts a message the server did not take back in the box, and says why', async () => {
    setup(() => new Fail(429, 'Too many answers at once. Wait for one to end.'));
    await ask('Hello there');
    await waitFor(() => expect(screen.getByText('Too many answers at once. Wait for one to end.')).toBeTruthy());
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Hello there');
    expect(within(log()).queryByText('Hello there')).toBeNull();
  });

  it('keeps what arrived of an answer cut off, and says it was cut off', async () => {
    setup(() => new Response('data: {"type":"turn","turn":1,"conversation":"c1"}\n\ndata: {"type":"text","delta":"Half an answer"}\n\n'));
    await ask('Explain');
    await waitFor(() => expect(screen.getByText(en['chat.interrupted'])).toBeTruthy());
    expect(within(log()).getByText('Half an answer')).toBeTruthy();
    expect(within(log()).getByText('Explain')).toBeTruthy();
  });

  it('stops an answer on request, and says so', async () => {
    setup(
      (r) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"type":"turn","turn":1,"conversation":"c1"}\n\n'));
              r.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
            },
          }),
        ),
    );
    const user = await ask('Build a big dashboard');
    const stop = await screen.findByRole('button', { name: t('chat.stop') });
    await user.click(stop);
    await waitFor(() => expect(within(log()).getByText(en['chat.notice.stopped'])).toBeTruthy());
    expect(screen.getByRole('button', { name: t('chat.send') })).toBeTruthy();
  });

  it('stops the answer on the server, which then ends the stream itself', async () => {
    let end: (() => void) | null = null;
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'POST /api/chat': () => ({ id: 'c1' }),
      'POST /api/chat/c1/messages': () =>
        new Response(
          new ReadableStream({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode('data: {"type":"turn","turn":1,"conversation":"c1"}\n\n'));
              end = () => {
                controller.enqueue(enc.encode('data: {"type":"notice","code":"stopped","message":"Stopped."}\n\ndata: {"type":"done","turn":1,"stored":false}\n\n'));
                controller.close();
              };
            },
          }),
        ),
      'POST /api/chat/c1/stop': () => {
        end?.();
        return { ok: true, stopped: true };
      },
    });
    render(<ChatPanel dashboard="sales" usage={usage} context={() => ({})} />);
    const user = await ask('Build a big dashboard');
    await user.click(await screen.findByRole('button', { name: t('chat.stop') }));
    await waitFor(() => expect(within(log()).getByText(en['chat.notice.stopped'])).toBeTruthy());
    expect(server.to('POST /api/chat/c1/stop')).toHaveLength(1);
    expect(within(log()).getAllByText(en['chat.notice.stopped'])).toHaveLength(1);
  });

  it('after a stop on the server, offers to go on and keeps a message written meanwhile in the box; a double click on Send stops nothing', async () => {
    let end: (() => void) | null = null;
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'POST /api/chat': () => ({ id: 'c1' }),
      'POST /api/chat/c1/messages': () =>
        new Response(
          new ReadableStream({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode('data: {"type":"turn","turn":1,"conversation":"c1"}\n\ndata: {"type":"text","delta":"Half"}\n\n'));
              end = () => {
                controller.enqueue(enc.encode('data: {"type":"notice","code":"stopped","message":"Stopped."}\n\ndata: {"type":"done","turn":1,"stored":true}\n\n'));
                controller.close();
              };
            },
          }),
        ),
      'POST /api/chat/c1/stop': () => {
        end?.();
        return { ok: true, stopped: true };
      },
    });
    render(<ChatPanel dashboard="sales" usage={usage} context={() => ({})} />);
    const user = await ask('Build a big dashboard');
    // Back in the box after sending; the second click of a double click on Send lands on Stop and stops nothing.
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    const stop = await screen.findByRole('button', { name: t('chat.stop') });
    fireEvent.click(stop, { detail: 2 });
    expect(server.to('POST /api/chat/c1/stop')).toHaveLength(0);
    await user.type(screen.getByRole('textbox'), 'Then this{Enter}');
    await user.click(stop);
    await waitFor(() => expect(within(log()).getByText(en['chat.notice.stopped'])).toBeTruthy());
    // An unfinished turn: it can be continued, and the message written meanwhile waits in the box, unsent.
    expect(await screen.findByRole('button', { name: t('chat.retry.continue') })).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Then this');
    expect(server.to('POST /api/chat/c1/messages')).toHaveLength(1);
  });

  it('sends a message written during an answer with the files attached meanwhile, not those of the message before', async () => {
    let finish: (() => void) | null = null;
    let n = 0;
    let f = 0;
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'POST /api/chat': () => ({ id: 'c1' }),
      'POST /api/chat/c1/files': (r) => ({ id: `f${++f}`, name: r.query.get('name'), kind: 'text', size: 10 }),
      'POST /api/chat/c1/messages': () => {
        if (++n > 1) return eventStream([{ type: 'turn', turn: 2, conversation: 'c1' }, { type: 'done', turn: 2, stored: true }]);
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'turn', turn: 1, conversation: 'c1' })}\n\n`));
            finish = () => {
              controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'done', turn: 1, stored: true })}\n\n`));
              controller.close();
            };
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const { container } = render(<ChatPanel dashboard="sales" usage={usage} context={() => ({})} />);
    const user = userEvent.setup({ delay: null });
    const picker = container.querySelector('input[type=file]') as HTMLInputElement;
    await user.upload(picker, new File(['a'], 'first.csv', { type: 'text/csv' }));
    await waitFor(() => expect(server.to('POST /api/chat/c1/files')).toHaveLength(1));
    await ask('First question');
    await waitFor(() => expect(finish).not.toBeNull());
    await user.upload(picker, new File(['b'], 'second.csv', { type: 'text/csv' }));
    await waitFor(() => expect(server.to('POST /api/chat/c1/files')).toHaveLength(2));
    await user.type(screen.getByRole('textbox'), 'Second question{Enter}');
    finish!();
    await waitFor(() => expect(server.to('POST /api/chat/c1/messages')).toHaveLength(2));
    const sent = server.to('POST /api/chat/c1/messages').map((r) => r.body);
    expect(sent[0]).toMatchObject({ text: 'First question', files: ['f1'] });
    expect(sent[1]).toMatchObject({ text: 'Second question', files: ['f2'] });
    await waitFor(() => expect(screen.queryByRole('list', { name: t('attach.title') })).toBeNull());
  });

  it('takes back the files waiting in the tray when another conversation opens', async () => {
    const answer = { conclusion: 'The North fell.', findings: [], ruled_out: [], unverified: [], next_step: '', visuals: [] };
    const conversation = (id: string, items: unknown[]) => ({ id, title: 'Sales', mode: 'analysis', dashboard: null, running: false, items });
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'GET /api/chat/c7': () => conversation('c7', [{ kind: 'user', turn: 1, text: 'Why did sales drop?' }, { kind: 'analysis', turn: 1, answer }]),
      'POST /api/chat/c7/files': () => ({ id: 'f1', name: 'notes.csv', kind: 'text', size: 5 }),
      'DELETE /api/chat/c7/files/f1': () => ({ ok: true }),
      'POST /api/chat/c7/fork': () => ({ id: 'c8' }),
      'GET /api/chat/c8': () => conversation('c8', []),
    });
    const { container } = render(<ChatPanel conversation="c7" usage={usage} context={() => ({})} mode="analysis" />);
    const user = userEvent.setup({ delay: null });
    const branch = await screen.findByRole('button', { name: t('chat.fork.edit') });
    await user.upload(container.querySelector('input[type=file]') as HTMLInputElement, new File(['n'], 'notes.csv', { type: 'text/csv' }));
    await waitFor(() => expect(server.to('POST /api/chat/c7/files')).toHaveLength(1));
    expect(screen.getByRole('list', { name: t('attach.title') })).toBeTruthy();
    // A copy of the analysis: the file was uploaded to the one copied, which would refuse it with the copy's next message.
    await user.click(branch);
    await waitFor(() => expect(server.to('DELETE /api/chat/c7/files/f1')).toHaveLength(1));
    expect(screen.queryByRole('list', { name: t('attach.title') })).toBeNull();
  });

  it('follows an answer again from where the connection broke', async () => {
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'POST /api/chat': () => ({ id: 'c1' }),
      'POST /api/chat/c1/messages': () => new Response('data: {"type":"turn","turn":1,"conversation":"c1"}\n\ndata: {"type":"text","delta":"First half, "}\n\n'),
      'GET /api/chat/c1/stream': () => eventStream([{ type: 'text', delta: 'second half.' }, { type: 'done', turn: 1, stored: true }]),
    });
    render(<ChatPanel dashboard="sales" usage={usage} context={() => ({})} />);
    await ask('Explain');
    await waitFor(() => expect(within(log()).getByText('First half, second half.')).toBeTruthy());
    expect(server.to('GET /api/chat/c1/stream')[0]!.query.get('after')).toBe('2');
    expect(screen.queryByText(en['chat.interrupted'])).toBeNull();
  });

  it('follows an answer still running when the conversation opens, drawing its turn from the start', async () => {
    fakeServer({
      'GET /api/chat': () => ({ conversations: [], next: null }),
      'GET /api/chat/c7': () => ({
        id: 'c7',
        title: 'Sales',
        mode: 'build',
        dashboard: null,
        running: true,
        items: [
          { kind: 'user', turn: 1, text: 'Explain' },
          { kind: 'text', turn: 1, text: 'Stored so far' },
        ],
      }),
      'GET /api/chat/c7/stream': () =>
        eventStream([{ type: 'turn', turn: 1, conversation: 'c7' }, { type: 'text', delta: 'The whole answer.' }, { type: 'done', turn: 1, stored: true }]),
    });
    render(<ChatPanel conversation="c7" usage={usage} context={() => ({})} />);
    await waitFor(() => expect(within(log()).getByText('The whole answer.')).toBeTruthy());
    expect(within(log()).queryByText('Stored so far')).toBeNull();
    expect(within(log()).getByText('Explain')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: t('chat.send') })).toBeTruthy());
  });

  it('says the month budget is used up, and takes no message then', () => {
    setup(() => eventStream([]), { usage: { ...usage, used_usd: 10 } });
    expect(screen.getByText(en['chat.notice.limit'])).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
  });

  it('shows what the open conversation has cost and how full it is, and keeps it up as answers come', async () => {
    fakeServer({
      'GET /api/chat': () => ({ conversations: [] }),
      'GET /api/chat/c7': () => ({
        id: 'c7',
        title: 'Sales',
        mode: 'build',
        dashboard: null,
        running: false,
        items: [{ kind: 'user', turn: 1, text: 'Sales' }],
        usage: { usd: 0.42, context_tokens: 52_000 },
      }),
      'POST /api/chat/c7/messages': () =>
        eventStream([
          { type: 'turn', turn: 2, conversation: 'c7' },
          { type: 'usage', used_usd: 2, limit_usd: 10, conversation_usd: 0.9, context_tokens: 160_000 },
          { type: 'done', turn: 2 },
        ]),
    });
    render(<ChatPanel conversation="c7" usage={usage} context={() => ({})} />);
    await screen.findByText(t('chat.usage.conversation', { usd: '$0.42' }));
    const meter = screen.getByRole('img', { name: t('chat.context', { tokens: '52K', trim: '150K', summary: '400K' }) });
    expect((meter.querySelector('i') as HTMLElement).style.width).toBe('13%');
    await ask('More');
    await screen.findByText(t('chat.usage.conversation', { usd: '$0.90' }));
    expect(screen.getByRole('img', { name: t('chat.context', { tokens: '160K', trim: '150K', summary: '400K' }) })).toBeTruthy();
  });

  it('names each attached file for what it is: a web page is kept as text, like a spreadsheet', async () => {
    const file = (name: string, file_kind: 'image' | 'pdf' | 'text') => ({ kind: 'file', turn: 1, name, media_type: 'text/plain', file_kind });
    const server = fakeServer({
      'GET /api/chat': () => ({ conversations: [] }),
      'GET /api/chat/c7': () => ({
        id: 'c7',
        title: 'Rebuild it',
        mode: 'create',
        dashboard: null,
        running: false,
        items: [file('leads.xlsx', 'text'), file('Weekly report.HTML', 'text'), file('old.htm', 'text'), file('scan.pdf', 'pdf'), { kind: 'user', turn: 1, text: 'Rebuild it' }],
      }),
    });
    render(<ChatPanel conversation="c7" usage={usage} context={() => ({})} onChange={vi.fn()} />);
    await waitFor(() => expect(within(log()).getByText('Rebuild it')).toBeTruthy());
    expect(server.to('GET /api/chat/c7')).toHaveLength(1);
    const tags = [...log().querySelectorAll('.chat-file')].map((el) => el.textContent);
    expect(tags).toEqual([`${en['chat.file.text']}leads.xlsx`, `${en['chat.file.page']}Weekly report.HTML`, `${en['chat.file.page']}old.htm`, `${en['chat.file.pdf']}scan.pdf`]);
  });
});
