import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { presentAddress, presentOptions, presentParams, usePresentation, type PresentOptions } from '../../../web/src/pages/dashboard/present';

/** A dashboard on a wall screen: what its address asks for, and what presenting does over time. */

afterEach(() => {
  vi.useRealTimers();
  delete document.documentElement.dataset['present'];
});

function Presented(props: { o: PresentOptions | null; tabs: string[]; active: string; setTab: (id: string) => void; reread: () => void; next?: () => void }) {
  usePresentation(props.o, { tabs: props.tabs.map((id) => ({ id })), activeTab: props.active, setTab: props.setTab, reread: props.reread, next: props.next });
  return null;
}

describe('presenting a dashboard', () => {
  it('reads its options from the address, within bounds, and writes them back', () => {
    expect(presentOptions(new URLSearchParams('region=North'))).toBeNull();
    expect(presentOptions(new URLSearchParams('present=1'))).toEqual({ refreshMinutes: 5, rotateTabs: false, list: [], everySeconds: 30 });
    expect(presentOptions(new URLSearchParams('present=1&refresh=0&rotate=tabs&every=5'))).toEqual({ refreshMinutes: 1, rotateTabs: true, list: [], everySeconds: 10 });
    expect(presentOptions(new URLSearchParams('present=1&rotate=sales,costs'))!.list).toEqual(['sales', 'costs']);
    expect(presentParams(new URLSearchParams('region=North&present=1&rotate=tabs'))).toEqual([
      ['present', '1'],
      ['rotate', 'tabs'],
    ]);
    expect(presentAddress('/d/sales', { refreshMinutes: 15, rotateTabs: true, everySeconds: 60 })).toBe('/d/sales?present=1&refresh=15&rotate=tabs&every=60');
    expect(presentAddress('/d/sales', { refreshMinutes: 5, rotateTabs: false, everySeconds: 30 })).toBe('/d/sales?present=1&refresh=5');
  });

  it('marks the page, reads the data again every few minutes and turns the tabs, then the next dashboard', () => {
    vi.useFakeTimers();
    const reread = vi.fn();
    const setTab = vi.fn();
    const next = vi.fn();
    const o = presentOptions(new URLSearchParams('present=1&refresh=5&rotate=tabs&every=30'))!;
    const { rerender, unmount } = render(<Presented o={o} tabs={['a', 'b']} active="a" setTab={setTab} reread={reread} next={next} />);
    expect(document.documentElement.dataset['present']).toBe('');
    vi.advanceTimersByTime(30_000);
    expect(setTab).toHaveBeenLastCalledWith('b');
    rerender(<Presented o={o} tabs={['a', 'b']} active="b" setTab={setTab} reread={reread} next={next} />);
    vi.advanceTimersByTime(30_000);
    expect(next).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5 * 60_000 - 60_000);
    expect(reread).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.documentElement.dataset['present']).toBeUndefined();
  });
});
