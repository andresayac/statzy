import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { t } from '../../../web/src/i18n';
import { PresenceBar, presenceText } from '../../../web/src/pages/dashboard/PresenceBar';

/** Who else has the draft open, over the dashboard. */

const person = (id: string, name: string, editing = false, block: string | null = null) => ({ id, name, editing, block });

describe('PresenceBar', () => {
  it('shows nothing when the person is alone', () => {
    const { container } = render(<PresenceBar people={[]} changed={null} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows a face for each, says what they do, and counts the rest', () => {
    const people = [person('1', 'Ana Ruiz', true, 'Summary'), person('2', 'Luis Gil', true), person('3', 'Eva'), person('4', 'Pia'), person('5', 'Noa'), person('6', 'Iker')];
    render(<PresenceBar people={people} changed={t('live.changed', { who: 'Ana Ruiz' })} />);
    const group = screen.getByRole('group', { name: t('live.here') });
    expect(group.querySelectorAll('.avatar')).toHaveLength(4);
    expect(group.querySelector('.avatar.is-editing')!.textContent).toBe('AR');
    expect(screen.getByText(t('live.editingBlock', { name: 'Ana Ruiz', block: 'Summary' }))).toBeTruthy();
    expect(screen.getByText(t('live.editing', { name: 'Luis Gil' }))).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(t('live.changed', { who: 'Ana Ruiz' }));
    expect(presenceText(person('7', 'Eva'))).toBe(t('live.looking', { name: 'Eva' }));
  });
});
