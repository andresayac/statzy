import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../../web/src/i18n';
import { ExportMenu, usePrintShortcut } from '../../../web/src/pages/exportPage';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The download menu: the page, each data source as the page read it, and every row of one it read only part of. */

describe('the download menu', () => {
  it('offers every row of a source the page read only part of, where the dashboard can export it', async () => {
    const onCsv = vi.fn();
    const onAll = vi.fn();
    const sources = [
      { id: 'sales', label: 'Sales', truncated: true },
      { id: 'stores', label: 'Stores' },
    ];
    const view = render(<ExportMenu sources={sources} onCsv={onCsv} onAll={onAll} imageBusy={false} />);
    await userEvent.click(screen.getByRole('button', { name: t('dash.download') }));
    const items = screen.getAllByRole('menuitem').map((m) => m.textContent);
    expect(items).toContain(t('dash.download.all', { name: 'Sales' }));
    expect(items).not.toContain(t('dash.download.all', { name: 'Stores' }));
    await userEvent.click(screen.getByRole('menuitem', { name: t('dash.download.all', { name: 'Sales' }) }));
    expect(onAll).toHaveBeenCalledWith('sales');
    expect(onCsv).not.toHaveBeenCalled();
    // Without it (a share link), only what the page read.
    view.unmount();
    render(<ExportMenu sources={sources} onCsv={onCsv} imageBusy={false} />);
    await userEvent.click(screen.getByRole('button', { name: t('dash.download') }));
    expect(screen.queryByRole('menuitem', { name: t('dash.download.all', { name: 'Sales' }) })).toBeNull();
  });
});

describe('the browser’s Print shortcut on a dashboard', () => {
  it('prints as Download › PDF does: the frame at the sheet’s width, without the note on how to print it whole', async () => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    frame.className = 'dash-frame';
    const seen: { width: boolean; ready: boolean }[] = [];
    vi.spyOn(window, 'print').mockImplementation(() => {
      seen.push({ width: frame.classList.contains('for-print'), ready: document.documentElement.classList.contains('print-ready') });
    });
    const { rerender } = renderHook(({ on }: { on: boolean }) => usePrintShortcut(on), { initialProps: { on: true } });
    const press = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, cancelable: true }));
    expect(press()).toBe(false);
    await waitFor(() => expect(seen).toEqual([{ width: true, ready: true }]), { timeout: 4000 });
    window.dispatchEvent(new Event('afterprint'));
    expect(document.documentElement.classList.contains('print-ready')).toBe(false);
    // A dashboard behind another tab leaves the shortcut to the browser.
    rerender({ on: false });
    expect(press()).toBe(true);
    frame.remove();
  });
});
