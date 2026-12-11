import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { Dashboard, FilterValues, TouchEdit } from '../../../web/src/api';
import { useFramePayload, type FramePage, type PageData } from '../../../web/src/pages/dashboard/payload';
import { useDashboardData } from '../../../web/src/pages/dashboard/useDashboardData';
import { useDashboardDoc } from '../../../web/src/pages/dashboard/useDashboardDoc';
import { useDraftHistory } from '../../../web/src/pages/dashboard/useDraftHistory';
import { useDraftPresence } from '../../../web/src/pages/dashboard/useDraftPresence';
import { useFilterAddress } from '../../../web/src/pages/dashboard/useFilterAddress';
import { useFrameSelection } from '../../../web/src/pages/dashboard/useFrameSelection';
import { recentDashboards } from '../../../web/src/shell';
import { Fail, fakeServer, type Request } from '../fake-server';
import { dashboard, pageData } from './fixtures';

/** The hooks the dashboard page is made of. Their API calls go to a fake server. */

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const body = (r: Request) => r.body as Record<string, unknown>;
/** Waits for a hook's answers, checking often: the fake server answers at once. */
const until = (check: () => void) => waitFor(check, { interval: 2 });

describe('useDraftHistory', () => {
  /** A server whose draft moves one version forward with each change, from the base it is given. */
  function drafts(over: { edit?: (r: Request) => unknown; revert?: (r: Request) => unknown } = {}) {
    let next = 0;
    const save = (r: Request) => ({ version: (next = Math.max(next, Number(body(r)['base_version'])) + 1) });
    return fakeServer({
      'POST /api/dashboards/sales/edit': over.edit ?? save,
      'POST /api/dashboards/sales/revert': over.revert ?? save,
    });
  }

  type Props = Partial<Parameters<typeof useDraftHistory>[0]>;
  /** The hook on a page that reads the draft after each change, as DashboardView does (unless reads: false). */
  function mount(props: Props & { reads?: boolean } = {}) {
    const { reads = true, ...given } = props;
    let shown = given.draftVersion === undefined ? 2 : given.draftVersion;
    let last: Props = {};
    const settled = vi.fn(() => {
      if (!reads) return;
      shown = Math.max(shown ?? 0, hook.result.current.latestDraft() ?? 0);
      hook.rerender(last);
    });
    const hook = renderHook(
      (p: Props) => {
        last = p;
        return useDraftHistory({ name: 'sales', active: true, editing: true, settled, ...given, ...p, draftVersion: p.draftVersion !== undefined ? p.draftVersion : shown });
      },
      { initialProps: {} },
    );
    return { ...hook, settled };
  }

  const remove = (block: string): TouchEdit => ({ op: 'remove', block });
  const idle = (result: { current: { busy: boolean } }) => until(() => expect(result.current.busy).toBe(false));

  it('saves an edit on the draft on screen, says so, and puts it on the undo stack', async () => {
    const server = drafts();
    const { result, settled } = mount();
    act(() => result.current.applyEdit(remove('a')));
    expect(result.current.busy).toBe(true);
    expect(result.current.status).toEqual({ kind: 'saving', text: 'Saving…' });
    await idle(result);
    expect(body(server.to('POST /api/dashboards/sales/edit')[0]!)).toEqual({ edit: remove('a'), base_version: 2, copy_label: 'copy' });
    expect(result.current.status).toEqual({ kind: 'saved', text: 'Saved as version 3' });
    expect(result.current.undoSteps).toEqual([{ from: 2, to: 3 }]);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(result.current.latestDraft()).toBe(3);
  });

  it('runs changes one after another, each on the draft the one before saved', async () => {
    const server = drafts();
    const { result } = mount();
    act(() => {
      result.current.applyEdit(remove('a'));
      result.current.applyEdit(remove('b'));
      result.current.applyEdit({ op: 'width', block: 'c', width: 'half' });
    });
    await idle(result);
    expect(server.to('POST /api/dashboards/sales/edit').map((r) => body(r)['base_version'])).toEqual([2, 3, 4]);
    expect(result.current.undoSteps).toEqual([
      { from: 2, to: 3 },
      { from: 3, to: 4 },
      { from: 4, to: 5 },
    ]);
  });

  it('applies a typed text to the version the frame drew it on', async () => {
    const server = drafts();
    const { result } = mount({ draftVersion: 5 });
    act(() => result.current.applyEdit({ op: 'text', node: 2, text: 'Hello' }, 4));
    await idle(result);
    expect(body(server.to('POST /api/dashboards/sales/edit')[0]!)['base_version']).toBe(4);
  });

  it('says when a change changed nothing, and keeps nothing to undo', async () => {
    drafts({ edit: (r) => ({ version: body(r)['base_version'] }) });
    const { result } = mount();
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    expect(result.current.status).toEqual({ kind: 'saved', text: 'Nothing changed' });
    expect(result.current.undoSteps).toEqual([]);
  });

  it('drops the undo stack when someone else saved the draft meanwhile', async () => {
    let stale = false;
    drafts({ edit: (r) => (stale ? new Fail(409, 'Someone saved it after you.', 'dashboard.stale') : { version: Number(body(r)['base_version']) + 1 }) });
    const { result, settled } = mount();
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    stale = true;
    act(() => result.current.applyEdit(remove('b')));
    await idle(result);
    expect(result.current.undoSteps).toEqual([]);
    expect(result.current.status).toEqual({ kind: 'error', text: 'Someone saved it after you.' });
    expect(settled).toHaveBeenCalledTimes(2);
  });

  it('made over a change someone else saved meanwhile, it undoes only itself', async () => {
    // The server made it on version 5: someone saved 3 and 4 in between.
    drafts({ edit: (r) => ({ version: Number(body(r)['base_version']) === 2 ? 3 : 6 }) });
    const { result } = mount();
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    expect(result.current.undoSteps).toEqual([{ from: 2, to: 3 }]);
    act(() => result.current.applyEdit(remove('b')));
    await idle(result);
    // Undoing goes back to 5, never to 3: their change stays; the step before would undo it, so it goes.
    expect(result.current.undoSteps).toEqual([{ from: 5, to: 6 }]);
  });

  it('asks whose change stays when someone changed the same block, and keeps either', async () => {
    const conflict = () => new Fail(400, 'Nothing was saved: Luis changed the block "Summary" meanwhile.', 'dashboard.conflict', { p1: 'Luis', p2: 'Summary', p3: 4 });
    const server = drafts({ edit: (r) => (body(r)['force'] ? { version: 5 } : conflict()) });
    const confirm = vi.spyOn(window, 'confirm');
    const { result, settled } = mount();
    // Without the app's dialog on the page, the first choice: theirs.
    act(() => result.current.applyEdit({ op: 'width', block: 'Summary', width: 'full' }));
    await idle(result);
    expect(server.to('POST /api/dashboards/sales/edit')).toHaveLength(1);
    expect(result.current.status).toEqual({ kind: 'saved', text: 'Their change stays: yours was not saved.' });
    expect(settled).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('undoes and redoes by saving the earlier version as a new draft', async () => {
    const server = drafts();
    const { result } = mount();
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    act(() => result.current.applyEdit(remove('b')));
    await idle(result);
    act(() => result.current.undo());
    await idle(result);
    // Back to version 3, saved as 5 on top of 4.
    expect(body(server.to('POST /api/dashboards/sales/revert')[0]!)).toEqual({ version: 3, base_version: 4 });
    expect(result.current.undoSteps).toEqual([{ from: 2, to: 3 }]);
    expect(result.current.redoSteps).toEqual([{ from: 5, to: 4 }]);
    act(() => result.current.redo());
    await idle(result);
    expect(body(server.to('POST /api/dashboards/sales/revert')[1]!)).toEqual({ version: 4, base_version: 5 });
    expect(result.current.undoSteps).toEqual([
      { from: 2, to: 3 },
      { from: 5, to: 6 },
    ]);
    expect(result.current.redoSteps).toEqual([]);
    // A new change clears what could be redone.
    act(() => result.current.undo());
    await idle(result);
    act(() => result.current.applyEdit(remove('c')));
    await idle(result);
    expect(result.current.redoSteps).toEqual([]);
  });

  it('puts a step back when undoing it failed, unless the draft moved', async () => {
    let failure: Fail | null = null;
    drafts({ revert: (r) => failure ?? { version: Number(body(r)['base_version']) + 1 } });
    const { result } = mount();
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    failure = new Fail(500, 'Database unavailable');
    act(() => result.current.undo());
    await idle(result);
    expect(result.current.undoSteps).toEqual([{ from: 2, to: 3 }]);
    expect(result.current.status).toEqual({ kind: 'error', text: 'Database unavailable' });
    failure = new Fail(409, 'Stale', 'dashboard.stale');
    act(() => result.current.undo());
    await idle(result);
    expect(result.current.undoSteps).toEqual([]);
    expect(result.current.redoSteps).toEqual([]);
  });

  it('forgets its stack when a page read shows the draft moved without it', async () => {
    drafts();
    const { result } = mount();
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    // The page read again after the change: the draft it saved.
    act(() => result.current.reconcile(dashboard({ draft_version: 3 })));
    expect(result.current.undoSteps).toHaveLength(1);
    // An answer read before the change: older, it says nothing.
    act(() => result.current.reconcile(dashboard({ draft_version: 2 })));
    expect(result.current.undoSteps).toHaveLength(1);
    // Someone else saved version 4.
    act(() => result.current.reconcile(dashboard({ draft_version: 4 })));
    expect(result.current.undoSteps).toEqual([]);
    expect(result.current.latestDraft()).toBe(4);
  });

  it('stays busy until the page shows the draft a change saved, so the next change starts from it', async () => {
    drafts();
    const { result, rerender } = mount({ reads: false });
    act(() => result.current.applyEdit({ op: 'look', look: { accent: 'emerald' } }));
    await until(() => expect(result.current.status).toEqual({ kind: 'saved', text: 'Saved as version 3' }));
    // Saved, but the controls still show version 2.
    expect(result.current.busy).toBe(true);
    rerender({ draftVersion: 3 });
    expect(result.current.busy).toBe(false);
  });

  it('keeps no earlier step under an assistant change made over a draft this page had not seen', async () => {
    drafts();
    const { result } = mount();
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    expect(result.current.undoSteps).toEqual([{ from: 2, to: 3 }]);
    // Someone saved 4 meanwhile; the assistant saved 5 on it. Undoing twice would bring 2 back, without their change.
    act(() => result.current.recordAssistant({ dashboard: 'sales', title: 'Sales', from: 4, to: 5, blocks: { added: [], changed: ['b'], removed: [], settings: false } }));
    expect(result.current.undoSteps).toEqual([{ from: 4, to: 5 }]);
    // On top of this page's own change, it stacks.
    act(() => result.current.recordAssistant({ dashboard: 'sales', title: 'Sales', from: 5, to: 6, blocks: { added: [], changed: ['c'], removed: [], settings: false } }));
    expect(result.current.undoSteps).toEqual([
      { from: 4, to: 5 },
      { from: 5, to: 6 },
    ]);
  });

  it('puts the assistant changes on the stack too, but not the first draft of a new dashboard', async () => {
    const server = drafts();
    const { result } = mount();
    act(() => result.current.recordAssistant({ dashboard: 'sales', title: 'Sales', from: 0, to: 1, blocks: { added: [], changed: [], removed: [], settings: false } }));
    expect(result.current.undoSteps).toEqual([]);
    act(() => result.current.recordAssistant({ dashboard: 'sales', title: 'Sales', from: 2, to: 7, blocks: { added: ['a'], changed: [], removed: [], settings: false } }));
    expect(result.current.undoSteps).toEqual([{ from: 2, to: 7 }]);
    // The next change goes on top of what the assistant saved.
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    expect(body(server.to('POST /api/dashboards/sales/edit')[0]!)['base_version']).toBe(7);
  });

  it('answers Ctrl+Z and Ctrl+Y while active, but not in a field nor before there is anything to undo', async () => {
    const server = drafts();
    const { result, rerender } = mount({ editing: false });
    const press = (key: string, more: KeyboardEventInit = {}, target: EventTarget = document.body) =>
      act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, ...more }));
      });
    press('z');
    expect(result.current.keysActive).toBe(false);
    act(() => result.current.applyEdit(remove('a')));
    await idle(result);
    expect(result.current.keysActive).toBe(true);
    const input = document.body.appendChild(document.createElement('input'));
    press('z', {}, input);
    expect(server.to('POST /api/dashboards/sales/revert')).toHaveLength(0);
    press('z');
    await idle(result);
    expect(server.to('POST /api/dashboards/sales/revert')).toHaveLength(1);
    press('y');
    await idle(result);
    expect(server.to('POST /api/dashboards/sales/revert')).toHaveLength(2);
    press('z', { shiftKey: true });
    // A page left behind in a tab does not answer keys.
    rerender({ active: false });
    press('z');
    await idle(result);
    expect(server.to('POST /api/dashboards/sales/revert')).toHaveLength(2);
    input.remove();
  });

  it('changes nothing before the page is read', () => {
    const server = drafts();
    const { result } = mount({ draftVersion: null });
    act(() => result.current.applyEdit(remove('a')));
    expect(result.current.busy).toBe(false);
    expect(server.requests).toEqual([]);
  });
});

describe('useDraftPresence', () => {
  function mount(props: Partial<Parameters<typeof useDraftPresence>[0]> = {}) {
    const onNewer = vi.fn();
    const hook = renderHook((p: Partial<Parameters<typeof useDraftPresence>[0]>) => useDraftPresence({ name: 'sales', enabled: true, editing: false, block: null, known: () => 3, onNewer, ...props, ...p }), {
      initialProps: {},
    });
    return { ...hook, onNewer };
  }

  it('says this window is there, shows who else is, and passes on a newer draft', async () => {
    const people = [{ id: 'u2', name: 'Luis Gil', editing: true, block: 'Summary' }];
    const server = fakeServer({ 'POST /api/dashboards/sales/presence': (r) => (body(r)['gone'] ? {} : { draft_version: 4, saved_by: { name: 'Luis Gil', mine: false, assistant: false, at: 'x' }, people }) });
    const { result, onNewer, rerender, unmount } = mount({ editing: true, block: 'Detail' });
    await until(() => expect(result.current).toEqual(people));
    const first = body(server.to('POST /api/dashboards/sales/presence')[0]!);
    expect(first).toMatchObject({ editing: true, block: 'Detail' });
    expect(String(first['client'])).toMatch(/^w-[\w-]{8,}$/);
    expect(onNewer).toHaveBeenCalledWith(expect.objectContaining({ draft_version: 4 }));
    // Another block: said at once.
    rerender({ block: 'Summary' });
    await until(() => expect(server.to('POST /api/dashboards/sales/presence').some((r) => body(r)['block'] === 'Summary')).toBe(true));
    unmount();
    await until(() => expect(server.to('POST /api/dashboards/sales/presence').at(-1)!.body).toMatchObject({ client: first['client'], gone: true }));
  });

  it('works over plain http, where the browser has no crypto.randomUUID, and keeps one id per window', async () => {
    const randomUUID = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(crypto), 'randomUUID');
    Object.defineProperty(Object.getPrototypeOf(crypto), 'randomUUID', { value: undefined, configurable: true });
    try {
      const server = fakeServer({ 'POST /api/dashboards/sales/presence': () => ({ draft_version: 3, saved_by: null, people: [] }) });
      const { rerender, unmount } = mount({ editing: true, block: 'Detail' });
      await until(() => expect(server.to('POST /api/dashboards/sales/presence').length).toBeGreaterThan(0));
      rerender({ block: 'Summary' });
      await until(() => expect(server.to('POST /api/dashboards/sales/presence').some((r) => body(r)['block'] === 'Summary')).toBe(true));
      const ids = new Set(server.to('POST /api/dashboards/sales/presence').map((r) => body(r)['client']));
      expect([...ids]).toEqual([expect.stringMatching(/^w-[0-9a-f]{32}$/)]);
      unmount();
    } finally {
      if (randomUUID) Object.defineProperty(Object.getPrototypeOf(crypto), 'randomUUID', randomUUID);
    }
  });

  it('says nothing for a page the person cannot edit, or not on the draft', async () => {
    const server = fakeServer({ 'POST /api/dashboards/sales/presence': () => ({ draft_version: 3, saved_by: null, people: [] }) });
    const { result } = mount({ enabled: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(server.to('POST /api/dashboards/sales/presence')).toHaveLength(0);
    expect(result.current).toEqual([]);
  });
});

describe('useDashboardDoc', () => {
  function mount(version?: string) {
    const onRead = vi.fn();
    const hook = renderHook(() => useDashboardDoc({ name: 'sales', version, team: 'demo/spain', onRead }));
    return { ...hook, onRead };
  }

  it('reads the page, remembers it among the dashboards opened lately, and reads it again on demand', async () => {
    const server = fakeServer({ 'GET /api/dashboards/sales': () => dashboard({ title: 'Sales 2026' }) });
    const { result, onRead } = mount('draft');
    expect(result.current.dash).toBeNull();
    await until(() => expect(result.current.dash).not.toBeNull());
    expect(server.requests[0]!.query.get('version')).toBe('draft');
    expect(onRead).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(false);
    expect(recentDashboards('demo/spain')[0]).toMatchObject({ name: 'sales', title: 'Sales 2026' });
    act(() => result.current.reload());
    await until(() => expect(onRead).toHaveBeenCalledTimes(2));
  });

  it('says there is no such dashboard only when the first read is refused', async () => {
    fakeServer({ 'GET /api/dashboards/sales': () => new Fail(404, 'Not found') });
    const { result } = mount();
    await until(() => expect(result.current.dash).toBe('missing'));

    let answer: unknown = dashboard();
    fakeServer({ 'GET /api/dashboards/sales': () => answer });
    const shown = mount();
    await until(() => expect(shown.result.current.dash).not.toBeNull());
    answer = new Fail(403, 'Not yours any more');
    act(() => shown.result.current.reload());
    await until(() => expect(shown.result.current.error).toBe('Not yours any more'));
    expect(shown.result.current.dash).toMatchObject({ name: 'sales' });
  });

  it('says why a read failed, so it can be tried again', async () => {
    fakeServer({ 'GET /api/dashboards/sales': () => new Response('', { status: 502 }) });
    const { result } = mount();
    await until(() => expect(result.current.error).toBe('Something went wrong. Try again.'));
    expect(result.current.dash).toBeNull();
  });
});

describe('useDashboardData', () => {
  const tabs = [
    { id: 't1', label: 'One' },
    { id: 't2', label: 'Two' },
    { id: 't3', label: 'Three' },
  ];

  function mount(dash: Dashboard | null, values: FilterValues = {}, activeTab: string | undefined = undefined) {
    return renderHook((p: { dash: Dashboard | null; values: FilterValues; activeTab: string | undefined }) => useDashboardData({ name: 'sales', ...p }), {
      initialProps: { dash, values, activeTab },
    });
  }

  const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('asks for the data of the version and tab on screen at once, and later ones after a pause', async () => {
    vi.useFakeTimers();
    const server = fakeServer({ 'GET /api/dashboards/sales/data': () => pageData() });
    const dash = dashboard({ doc: { tabs } });
    const { result, rerender } = mount(dash, { period: 'last_7_days' }, 't1');
    expect(result.current.loading).toBe(true);
    await flush();
    expect(server.requests.map((r) => r.query.toString())).toEqual(['period=last_7_days&version=draft&tab=t1']);
    expect(result.current.data).toMatchObject({ tab: 't1', version: 'draft:2' });
    expect(result.current.loading).toBe(false);
    expect(result.current.params().toString()).toBe('period=last_7_days&version=draft');

    // The same filters as a new object ask for nothing.
    rerender({ dash, values: { period: 'last_7_days' }, activeTab: 't1' });
    // Picking several chips in a row asks once.
    rerender({ dash, values: { period: 'last_7_days', brand: ['A'] }, activeTab: 't1' });
    await flush(100);
    rerender({ dash, values: { period: 'last_7_days', brand: ['A', 'B'] }, activeTab: 't1' });
    await flush(249);
    expect(server.to('GET /api/dashboards/sales/data').filter((r) => r.query.get('tab') === 't1')).toHaveLength(1);
    await flush(1);
    expect(server.requests.at(-1)!.query.getAll('brand')).toEqual(['A', 'B']);
  });

  it('stops waiting for data nobody will see', async () => {
    vi.useFakeTimers();
    const pending: Request[] = [];
    fakeServer({ 'GET /api/dashboards/sales/data': (r) => (pending.push(r), new Promise(() => undefined)) });
    const dash = dashboard();
    const { rerender } = mount(dash, { period: 'a' });
    await flush();
    rerender({ dash, values: { period: 'b' }, activeTab: undefined });
    expect(pending[0]!.signal!.aborted).toBe(true);
  });

  it('reads past the server cache on refresh, and says how long it has been waiting', async () => {
    vi.useFakeTimers();
    let slow = false;
    const server = fakeServer({ 'GET /api/dashboards/sales/data': () => (slow ? new Promise(() => undefined) : pageData()) });
    const { result } = mount(dashboard());
    await flush();
    slow = true;
    act(() => result.current.refresh());
    await flush(250);
    expect(server.requests.at(-1)!.query.get('fresh')).toBe('1');
    await flush(2600);
    expect(result.current.waited).toBe(2);
    expect(result.current.loading).toBe(true);
  });

  it('says why the data could not be read', async () => {
    vi.useFakeTimers();
    fakeServer({ 'GET /api/dashboards/sales/data': () => new Fail(400, 'The dataset failed: column x does not exist') });
    const { result } = mount(dashboard());
    await flush();
    expect(result.current.error).toBe('The dataset failed: column x does not exist');
    expect(result.current.loading).toBe(false);
  });

  it('loads the other tabs quietly once the tab on screen has its data, once each', async () => {
    vi.useFakeTimers();
    const server = fakeServer({ 'GET /api/dashboards/sales/data': () => pageData() });
    const dash = dashboard({ doc: { tabs } });
    const { rerender } = mount(dash, {}, 't1');
    await flush();
    await flush(1500);
    expect(server.requests.map((r) => r.query.get('tab'))).toEqual(['t1', 't2', 't3']);
    // Back on a tab already read: nothing is read twice.
    rerender({ dash, values: {}, activeTab: 't2' });
    await flush(250);
    await flush(1500);
    expect(server.requests.map((r) => r.query.get('tab'))).toEqual(['t1', 't2', 't3', 't2', 't1']);
  });

  it('waits for the page before asking for anything', async () => {
    vi.useFakeTimers();
    const server = fakeServer({});
    const { result } = mount(null);
    await flush(1000);
    expect(server.requests).toEqual([]);
    expect(result.current.loading).toBe(false);
  });
});

describe('useFramePayload', () => {
  const page = (over: Partial<FramePage> = {}): FramePage => ({ frame_html: '<section data-block="a"></section>', locale: 'en-US', currency: 'EUR', doc: {}, ...over });
  type Props = { page: FramePage | null; data: PageData | null; loading: boolean; version?: string; highlight?: string[]; rev?: number };
  const mount = (initialProps: Props) =>
    renderHook((p: Props) => useFramePayload(p.page, p.data, { theme: 'light', loading: p.loading, version: p.version, highlight: p.highlight, rev: p.rev, tab: 't1' }), { initialProps });

  it('draws placeholders while the first data loads, then the page with its data', () => {
    const { result, rerender } = mount({ page: page(), data: null, loading: true });
    expect(result.current).toMatchObject({ skeleton: true, tab: 't1', data: {} });
    const data = { ...pageData(), tab: 't2', version: 'draft:2' };
    rerender({ page: page({ doc: { look: { accent: 'teal' } } }), data, loading: false, version: 'draft:2', highlight: ['a'], rev: 2 });
    expect(result.current).toEqual({
      html: page().frame_html,
      data: data.data,
      filters: {},
      theme: 'light',
      locale: 'en-US',
      // The viewer's language, for the components' words.
      language: 'en',
      tab: 't2',
      highlight: ['a'],
      look: { accent: 'teal' },
      currency: 'EUR',
      rev: 2,
    });
  });

  it('draws what-if parameters over the data on screen, with a new payload only when one moves', () => {
    const data = { ...pageData({ filters: { period: { from: '2026-12-01', to: '2026-12-10', preset: 'this_month', previous_from: '', previous_to: '' } } }), version: 'draft:2' };
    const { result, rerender } = renderHook((p: { parameters: Record<string, number> }) => useFramePayload(page(), data, { theme: 'light', loading: false, version: 'draft:2', parameters: p.parameters }), {
      initialProps: { parameters: { growth: 5 } },
    });
    const first = result.current;
    expect(first?.filters).toEqual({ period: data.filters['period'], growth: 5 });
    rerender({ parameters: { growth: 5 } });
    expect(result.current).toBe(first);
    rerender({ parameters: { growth: 8 } });
    expect(result.current?.filters['growth']).toBe(8);
    expect(result.current?.data).toBe(data.data);
  });

  it('sends the images its page shows, and draws nothing new for the same images read again', () => {
    const data = { ...pageData(), version: 'draft:2' };
    const withImages = (assets: Record<string, string>) => page({ assets });
    const { result, rerender } = renderHook((p: { page: FramePage }) => useFramePayload(p.page, data, { theme: 'light', loading: false, version: 'draft:2' }), {
      initialProps: { page: withImages({ aaaaaaaaaaaaaaaa: 'data:image/png;base64,AAAA' }) },
    });
    const first = result.current;
    expect(first?.assets).toEqual({ aaaaaaaaaaaaaaaa: 'data:image/png;base64,AAAA' });
    rerender({ page: withImages({ aaaaaaaaaaaaaaaa: 'data:image/png;base64,AAAA' }) });
    expect(result.current).toBe(first);
    rerender({ page: withImages({ aaaaaaaaaaaaaaaa: 'data:image/png;base64,AAAA', bbbbbbbbbbbbbbbb: 'data:image/png;base64,BBBB' }) });
    expect(Object.keys(result.current?.assets ?? {})).toEqual(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']);
    rerender({ page: page() });
    expect(result.current?.assets).toBeUndefined();
  });

  it('makes no new payload for a page read again unchanged, which would redraw every chart', () => {
    const data = { ...pageData(), version: 'draft:2' };
    const { result, rerender } = mount({ page: page({ doc: { look: { accent: 'teal' } } }), data, loading: false, version: 'draft:2', highlight: ['a'] });
    const first = result.current;
    rerender({ page: page({ doc: { look: { accent: 'teal' } } }), data, loading: true, version: 'draft:2', highlight: ['a'] });
    expect(result.current).toBe(first);
  });

  it('makes no new payload for the same figures read again, so the frame keeps how its tables were sorted', () => {
    const data = { ...pageData(), version: 'draft:2' };
    const { result, rerender } = mount({ page: page(), data, loading: false, version: 'draft:2' });
    const first = result.current;
    // A live page read again: a new object, the same figures.
    rerender({ page: page(), data: structuredClone(data), loading: false, version: 'draft:2' });
    expect(result.current).toBe(first);
    const moved = structuredClone(data);
    (moved.data['totals'] as { rows: unknown[][] }).rows[0]![0] = 999;
    rerender({ page: page(), data: moved, loading: false, version: 'draft:2' });
    expect(result.current).not.toBe(first);
    expect(result.current?.data).toBe(moved.data);
  });

  it('keeps what it drew until the data of the version on screen comes', () => {
    const data = { ...pageData(), version: 'draft:2' };
    const { result, rerender } = mount({ page: page(), data, loading: false, version: 'draft:2' });
    const first = result.current;
    rerender({ page: page({ frame_html: '<section data-block="b"></section>' }), data, loading: true, version: 'draft:3' });
    expect(result.current).toBe(first);
    rerender({ page: page(), data: null, loading: false, version: 'draft:3' });
    expect(result.current).toBeNull();
  });
});

describe('useFilterAddress', () => {
  it('opens with the filters and tab of its address, and writes changes back silently', async () => {
    history.replaceState(null, '', '/d/sales?period=last_7_days&tab=t2&version=draft');
    const tabs = [
      { id: 't1', label: 'One' },
      { id: 't2', label: 'Two' },
    ];
    const query = new URLSearchParams(location.search);
    const { result, rerender } = renderHook((p: { shownVersion: string }) => useFilterAddress({ name: 'sales', query, version: 'draft', tabs, shownVersion: p.shownVersion }), {
      initialProps: { shownVersion: '' },
    });
    expect(result.current.values).toEqual({ period: 'last_7_days' });
    expect(result.current.activeTab).toBe('t2');
    rerender({ shownVersion: 'draft:2' });
    act(() => result.current.setValues({ period: 'this_month', brand: ['A'] }));
    expect(location.pathname + location.search).toBe('/d/sales?period=this_month&brand=A&version=draft&tab=t2');
    // The first tab is the page's own: no need to name it.
    act(() => result.current.setTab('t1'));
    expect(location.search).toBe('?period=this_month&brand=A&version=draft');
    // An unknown tab is the first.
    act(() => result.current.setTab('t9'));
    expect(result.current.activeTab).toBe('t1');
    const before = history.length;
    act(() => result.current.open(null));
    expect(location.search).toBe('?period=this_month&brand=A');
    expect(history.length).toBe(before + 1);
  });
});

describe('useFrameSelection', () => {
  it('numbers each command for the frame, and clears a selection here and there', () => {
    const { result } = renderHook(() => useFrameSelection());
    act(() => result.current.tell({ type: 'select-path', depth: 1 }));
    expect(result.current.command).toEqual({ seq: 1, msg: { type: 'select-path', depth: 1 } });
    act(() => result.current.setSelection({ node: 1, block: 'a', tag: 'td', text: '', rows: [], sources: [], attributes: {}, path: [] }));
    act(() => result.current.clear());
    expect(result.current.selection).toBeNull();
    expect(result.current.command).toEqual({ seq: 2, msg: { type: 'select-clear' } });
  });
});
