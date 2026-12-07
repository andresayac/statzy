import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BlockLibrary } from '../../../web/src/pages/dashboard/BlockLibrary';
import { api } from '../../../web/src/api';

/* Every component the team can use, by what it is for, each one a request to the assistant. */

const specs = [
  { tag: 'pt-kpi', title: 'Key figure', description: 'One large number with a label. More words.', attributes: {} },
  { tag: 'pt-sankey', title: 'Flow between stages', description: 'How volume flows from one stage to the next.', attributes: {} },
  { tag: 'pt-x-cohort', title: 'Cohort grid', description: 'The team’s own grid of cohorts.', attributes: {} },
];

describe('the block library', () => {
  it('groups components by purpose, searches them, and starts a request with the one picked', async () => {
    vi.spyOn(api, 'components').mockResolvedValue({ components: specs as never });
    const onPrepare = vi.fn();
    const onClose = vi.fn();
    render(<BlockLibrary onPrepare={onPrepare} onClose={onClose} />);
    const dialog = await screen.findByRole('dialog', { name: 'Components' });
    expect(within(dialog).getByRole('heading', { name: 'Key figures' })).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Flows' })).toBeTruthy();
    // A component of no known purpose (a plugin's, the team's own) is under More.
    expect(within(dialog).getByRole('heading', { name: 'More' })).toBeTruthy();
    expect(within(dialog).getByText('One large number with a label.')).toBeTruthy();
    await userEvent.type(within(dialog).getByRole('searchbox'), 'cohort');
    expect(within(dialog).queryByText('Key figure')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: /Cohort grid/ }));
    expect(onPrepare).toHaveBeenCalledWith('Add a Cohort grid (pt-x-cohort) that shows ');
    expect(onClose).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
