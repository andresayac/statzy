import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { request } from '../../web/src/api/client';
import { clearQueries, invalidate, invalidateOn, setQueryData, useQuery } from '../../web/src/lib/query';

/** One read of the server per key, shared by whoever shows it, read again when invalidated. */

afterEach(() => clearQueries());

function Shows({ name, fn }: { name: string; fn: () => Promise<string> }) {
  const q = useQuery(['thing', 'demo'], fn);
  return <p data-testid={name}>{q.loading ? 'loading' : q.error || q.data}</p>;
}

describe('the query cache', () => {
  it('asks the server once for two parts that show the same key', async () => {
    const fn = vi.fn(async () => 'one');
    render(
      <>
        <Shows name="a" fn={fn} />
        <Shows name="b" fn={fn} />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('one'));
    expect(screen.getByTestId('b').textContent).toBe('one');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('reads again what is shown when invalidated, by prefix; and takes an answer that already says it', async () => {
    let n = 0;
    const fn = vi.fn(async () => `v${++n}`);
    render(<Shows name="a" fn={fn} />);
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('v1'));
    act(() => invalidate(['thing']));
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('v2'));
    act(() => setQueryData<string>(['thing', 'demo'], () => 'set'));
    expect(screen.getByTestId('a').textContent).toBe('set');
    // Another prefix touches nothing.
    act(() => invalidate(['other']));
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('reads again what a successful change through the API touches, and nothing for a read or a failure', async () => {
    invalidateOn(/^\/api\/demo\/things(\/|$)/, ['thing']);
    const answers: Record<string, number> = { 'POST /api/demo/things': 200, 'GET /api/demo/things': 200, 'PUT /api/demo/things/x': 400, 'POST /api/demo/other': 200 };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const status = answers[`${init?.method ?? 'GET'} ${String(input)}`] ?? 404;
      return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: 'no' }), { status, headers: { 'content-type': 'application/json' } });
    });
    let n = 0;
    const fn = vi.fn(async () => `v${++n}`);
    render(<Shows name="a" fn={fn} />);
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('v1'));
    await act(() => request('GET', '/api/demo/things'));
    await act(() => request('POST', '/api/demo/other'));
    await act(() => request('PUT', '/api/demo/things/x').catch(() => undefined));
    expect(fn).toHaveBeenCalledTimes(1);
    await act(() => request('POST', '/api/demo/things'));
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('v2'));
    vi.restoreAllMocks();
  });

  it('says why it could not read, and forgets everything when cleared', async () => {
    const fn = vi.fn(async () => {
      throw new Error('down');
    });
    const view = render(<Shows name="a" fn={fn} />);
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('down'));
    view.unmount();
    clearQueries();
    render(<Shows name="a" fn={async () => 'back'} />);
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('back'));
  });
});
