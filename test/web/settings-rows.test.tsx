import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import { SettingRow, SettingsSection, Switch } from '../../web/src/ui';

/*
 * The pieces settings are made of: a section with its title, rows with a
 * name, one line and a control, a switch, and an ⓘ with the longer text.
 */

describe('settings rows', () => {
  it('names the section by its title alone, and each control by its row', () => {
    render(
      <SettingsSection title="Access" info="Who gets in, and for how long.">
        <SettingRow
          id="idle"
          label="Unused sessions"
          description="End after this long."
          control={
            <select id="idle" aria-describedby="idle-desc" defaultValue="7">
              <option value="7">7 days</option>
            </select>
          }
        />
      </SettingsSection>,
    );
    expect(screen.getByRole('region', { name: 'Access' })).toBeTruthy();
    const select = screen.getByRole('combobox', { name: 'Unused sessions' });
    expect(select.getAttribute('aria-describedby')).toBe('idle-desc');
    expect(document.getElementById('idle-desc')?.textContent).toBe('End after this long.');
  });

  it('turns a switch on and off, named by its row', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <SettingRow id="tf" label="Two-step sign-in" control={<Switch id="tf" checked={false} describedBy="tf-desc" onChange={onChange} />} />,
    );
    const user = userEvent.setup({ delay: null });
    const toggle = screen.getByRole('switch', { name: 'Two-step sign-in' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await user.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<SettingRow id="tf" label="Two-step sign-in" control={<Switch id="tf" checked onChange={onChange} />} />);
    await user.click(screen.getByRole('switch', { name: 'Two-step sign-in' }));
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('keeps the longer text behind an ⓘ until it is asked for', async () => {
    render(<SettingRow id="links" label="Share links" info="While off, the links that exist stop working." control={<Switch id="links" checked onChange={() => undefined} />} />);
    expect(screen.queryByText('While off, the links that exist stop working.')).toBeNull();
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: t('common.moreAbout', { name: 'Share links' }) }));
    expect(screen.getByRole('dialog').textContent).toBe('While off, the links that exist stop working.');
  });

  it('says a plain row’s name as text, for rows whose control is a few buttons', () => {
    render(<SettingRow id="sso" plain label="Identity provider" control={<button type="button">Set up</button>} />);
    expect(screen.getByText('Identity provider').tagName).toBe('SPAN');
    expect(screen.queryByLabelText('Identity provider')).toBeNull();
  });
});
