import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../../web/src/i18n';
import { ExportMenu } from '../../../web/src/pages/exportPage';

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
