import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../../web/src/i18n';
import { SectionJump } from '../../../web/src/pages/dashboard/SectionJump';

/** A long panel's sections, a jump each at its top: Share's link, access, emails, other teams and templates. */

describe('the jumps of a long panel', () => {
  it('names each section by its heading and scrolls only the panel to the one asked for', async () => {
    render(
      <div className="inspector-body">
        <SectionJump>
          <section>
            <h3>Share by link</h3>
          </section>
          <section>
            <h3>Who sees and edits it</h3>
          </section>
          <section>
            <h3>Send by email</h3>
          </section>
        </SectionJump>
      </div>,
    );
    const nav = screen.getByRole('navigation', { name: t('share.sections') });
    expect(Array.from(nav.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Share by link', 'Who sees and edits it', 'Send by email']);
    const panel = document.querySelector<HTMLElement>('.inspector-body')!;
    const scrollTo = vi.fn();
    panel.scrollTo = scrollTo as unknown as typeof panel.scrollTo;
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Send by email' }));
    expect(scrollTo).toHaveBeenCalledOnce();
    expect(document.activeElement?.textContent).toBe('Send by email');
  });

  it('shows no jumps for a short panel', () => {
    render(
      <SectionJump>
        <h3>One</h3>
        <h3>Two</h3>
      </SectionJump>,
    );
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});
