import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { PluginsAdmin } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { PluginsSetting } from '../../web/src/pages/AdminPlugins';
import { fakeServer } from './fake-server';

/** The installation's plugins, for its admins. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const plugins = (over: Partial<PluginsAdmin> = {}): PluginsAdmin => ({
  installed: [],
  pending: [],
  gallery: null,
  server_plugins: [],
  ...over,
});

describe('PluginsSetting', () => {
  it('tells a plugin installed since the start from one the server skipped, and why', async () => {
    fakeServer({
      'GET /api/admin/plugins': () =>
        plugins({
          pending: [
            { name: 'dials', version: '1.1.0', skipped: null },
            { name: 'broken', version: '2.0.0', skipped: 'server file index.js must be in a folder of its own' },
          ],
        }),
    });
    render(<PluginsSetting />);
    await screen.findByText(t('plugins.skipped'));
    expect(screen.getByText('broken 2.0.0: server file index.js must be in a folder of its own')).toBeTruthy();
    // Starting again loads the one installed; the skipped one is not said to be waiting for it.
    expect(screen.getByText(t('plugins.restart.installed', { name: 'dials', version: '1.1.0' }))).toBeTruthy();
    expect(screen.queryByText(t('plugins.restart.installed', { name: 'broken', version: '2.0.0' }))).toBeNull();
  });
});
