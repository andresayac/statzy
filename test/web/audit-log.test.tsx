import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AuditEntry } from '../../web/src/api';
import { hasMessage, t } from '../../web/src/i18n';
import { AuditLog } from '../../web/src/pages/AdminAudit';

/** The activity log names every action the interface has words for, and shows the rest as recorded. */

const entry = (id: number, action: string, details: Record<string, unknown> = {}): AuditEntry => ({
  id,
  at: '2026-12-09T10:00:00Z',
  action,
  target: 'ana@acme.com',
  details,
  actor: { name: 'Ana', email: 'ana@acme.com' },
  team: null,
});

describe('the activity log', () => {
  it('names each action by its message, sign-ins and domains among them, and an unknown one as it came', async () => {
    const entries = [entry(4, 'auth.sign_in', { method: 'password', address: '203.0.113.7' }), entry(3, 'auth.two_factor_failed', { braked: true }), entry(2, 'domain.verify'), entry(1, 'something.new')];
    render(<AuditLog load={async () => ({ entries, more: false })} showTeam title="Activity" />);
    expect(await screen.findByText(t('audit.action.auth.sign_in'))).toBeTruthy();
    expect(screen.getByText(t('audit.action.auth.two_factor_failed'))).toBeTruthy();
    expect(screen.getByText(t('audit.action.domain.verify'))).toBeTruthy();
    expect(screen.getByText('something.new')).toBeTruthy();
    expect(screen.getByText('method: password · address: 203.0.113.7')).toBeTruthy();
  });

  it('knows the messages it has, and nothing on the object behind them', () => {
    expect(hasMessage('audit.action.domain.add')).toBe(true);
    expect(hasMessage('audit.action.nope')).toBe(false);
    expect(hasMessage('constructor')).toBe(false);
  });
});
