import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { t } from '../../../web/src/i18n';
import { formatDay } from '../../../web/src/ui';
import { LateNotice } from '../../../web/src/pages/dashboard/LateNotice';
import { pageData } from './fixtures';

/** A page whose data arrives later than expected says so, quietly, above it. */

describe('the late data notice', () => {
  it('names the late source and how far its data goes, or the late ones, and says nothing when all is on time', () => {
    const view = render(<LateNotice data={pageData({ late: [{ source: 'sales', label: 'Sales', newest: '2026-12-01', within_hours: 24 }] })} />);
    expect(screen.getByRole('note').textContent).toBe(t('fresh.dashLate', { name: 'Sales', newest: formatDay('2026-12-01') }));
    view.rerender(
      <LateNotice
        data={pageData({
          late: [
            { source: 'sales', label: 'Sales', newest: '2026-12-01', within_hours: 24 },
            { source: 'stock', label: 'Stock', newest: '2026-12-02 08:00:00', within_hours: 6 },
          ],
        })}
      />,
    );
    expect(screen.getByRole('note').textContent).toBe(t('fresh.dashLateMany', { names: 'Sales, Stock' }));
    view.rerender(<LateNotice data={pageData()} />);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('names the columns a source’s dataset no longer gives, beside late data', () => {
    render(
      <LateNotice
        data={pageData({
          late: [{ source: 'sales', label: 'Sales', newest: '2026-12-01', within_hours: 24 }],
          columns_gone: [{ source: 'stock', label: 'Stock', missing: ['store', 'units'] }],
        })}
      />,
    );
    expect(screen.getAllByRole('note').map((n) => n.textContent)).toEqual([
      t('fresh.dashLate', { name: 'Sales', newest: formatDay('2026-12-01') }),
      t('schema.dashGone', { name: 'Stock', columns: 'store, units' }),
    ]);
  });
});
