import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CreatedLink } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { embedCode, SharePanel } from '../../web/src/pages/SharePanel';
import { ConfirmHost } from '../../web/src/ui';
import { SharedView } from '../../web/src/pages/SharedView';
import { Fail, fakeServer } from './fake-server';
import { EMBED_SCRIPT } from '../../src/embed-script';

/** A dashboard shown inside another site: the embedded view, and the link that lets a site show it. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TOKEN = 'sl_abcdefgh0123456789abcdefghijklmnop';

const shared = {
  title: 'Sales',
  description: 'Every order',
  version: { number: 3, saved_at: new Date().toISOString() },
  team: 'Spain',
  doc: {
    title: 'Sales',
    filters: [
      { name: 'period', type: 'date_range', label: 'Period', default: 'last_30_days' },
      { name: 'country', type: 'list', label: 'Country', options: { data: 'countries', column: 'country' } },
    ],
    data: { sales: { label: 'Sales' }, countries: { label: 'countries' } },
    drill: {},
    html: '<section data-block="a"><p>Hello</p></section>',
  },
  frame_html: '<section data-block="a"><p>Hello</p></section>',
  frame_plugins: ['core'],
  locale: 'en-US',
  currency: 'USD',
  design: null,
};

const data = () => ({ name: 'sales', version: 3, filters: {}, data: {}, loaded_at: new Date().toISOString() });

describe('SharedView inside another site', () => {
  it('shows only the dashboard: no bar, the title as the site asked, and not the filters its token fixes', async () => {
    history.replaceState(null, '', `/embed/${TOKEN}?title=0&theme=dark&country=campaign_5#jwt=head.body.sig`);
    const server = fakeServer({
      [`GET /api/shared/${TOKEN}`]: () => ({ ...shared, fixed: ['country'] }),
      [`GET /api/shared/${TOKEN}/data`]: data,
    });
    render(<SharedView source={{ kind: 'link', token: TOKEN }} theme="dark" embed={{ title: false, filters: true }} />);
    await screen.findByRole('combobox', { name: 'Period' });
    expect(screen.queryByText('Country')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Sales', level: 1 })).toBeNull();
    expect(document.querySelector('.shared-top')).toBeNull();
    expect(document.querySelector('.shared-foot')).toBeNull();
    await waitFor(() => expect(server.to(`GET /api/shared/${TOKEN}/data`)).toHaveLength(1));
    // The site's token goes with every request, in a header.
    expect(server.requests.every((r) => r.headers['x-share-key'] === 'head.body.sig')).toBe(true);
    // How it looks stays in its address; the token does not, nor what the display asked of the filters.
    expect(location.pathname + location.search + location.hash).toBe(`/embed/${TOKEN}?country=campaign_5&title=0&theme=dark`);
    expect(server.to(`GET /api/shared/${TOKEN}/data`)[0]!.query.has('title')).toBe(false);
    // The frame may be shown in that site too: it names the link by its start.
    expect(document.querySelector('iframe.dash-frame')?.getAttribute('src')).toContain('&embed=sl_abcdefgh');
  });

  it('hides the filters when the site asks, and keeps the title', async () => {
    history.replaceState(null, '', `/embed/${TOKEN}?filters=0`);
    fakeServer({ [`GET /api/shared/${TOKEN}`]: () => shared, [`GET /api/shared/${TOKEN}/data`]: data });
    render(<SharedView source={{ kind: 'link', token: TOKEN }} theme="light" embed={{ title: true, filters: false }} />);
    await screen.findByRole('heading', { name: 'Sales', level: 1 });
    expect(screen.queryByRole('combobox', { name: 'Period' })).toBeNull();
  });

  it('says it opens inside its site, without a token or once it expired', async () => {
    history.replaceState(null, '', `/embed/${TOKEN}`);
    fakeServer({ [`GET /api/shared/${TOKEN}`]: () => new Fail(401, 'This view opens only inside the site that shows it.', 'share.token_needed') });
    const { unmount } = render(<SharedView source={{ kind: 'link', token: TOKEN }} theme="light" embed={{ title: true, filters: true }} />);
    await screen.findByText(t('embed.token.title'));
    expect(screen.getByText(t('embed.token.body'))).toBeTruthy();
    // No password to ask for.
    expect(screen.queryByText(t('shared.password.title'))).toBeNull();
    unmount();
    history.replaceState(null, '', `/embed/${TOKEN}#jwt=old.token.sig`);
    render(<SharedView source={{ kind: 'link', token: TOKEN }} theme="light" embed={{ title: true, filters: true }} />);
    await screen.findByText(t('embed.token.expired'));
  });
});

/** The panel as the dashboard holds it: the new link is kept above it until dismissed. */
function Panel() {
  const [created, setCreated] = useState<CreatedLink | null>(null);
  return <SharePanel name="sales" title='Sales "2026"' filters={['region', 'period']} published created={created} onCreated={setCreated} onDismiss={() => setCreated(null)} />;
}

describe('SharePanel, for other sites', () => {
  it('creates a signed link: its sites, the code for them, the secret once, and how to sign', async () => {
    const server = fakeServer({
      'GET /api/dashboards/sales/links': () => ({
        enabled: true,
        url_base: 'https://dash.example.org/s/',
        embed_base: 'https://dash.example.org/embed/',
        links: [
          {
            prefix: 'sl_abcdefgh',
            label: '',
            created_by: 'Ana',
            created_at: new Date().toISOString(),
            expires_at: null,
            password: false,
            last_used_at: null,
            uses: 0,
            status: 'active',
            embed_sites: ['https://portal.example.com'],
            signed: true,
          },
        ],
      }),
      'POST /api/dashboards/sales/links': () => ({
        url: `https://dash.example.org/s/${TOKEN}`,
        embed_url: `https://dash.example.org/embed/${TOKEN}`,
        prefix: 'sl_abcdefgh',
        expires_at: null,
        embed_sites: ['https://portal.example.com'],
        secret: 'the-secret-0123456789',
      }),
    });
    render(<Panel />);
    const user = userEvent.setup({ delay: null });
    await screen.findByText(t('share.embeddedIn', { sites: 'https://portal.example.com' }));
    expect(screen.getByText(t('share.signedTag'))).toBeTruthy();

    await user.click(screen.getByRole('checkbox', { name: t('share.embed') }));
    await user.type(screen.getByRole('textbox', { name: t('share.embedSites') }), 'https://portal.example.com\nhttps://*.example.com');
    await user.type(screen.getByLabelText(t('share.password')), 'a password here');
    await user.click(screen.getByRole('checkbox', { name: t('share.signed') }));
    // A signed link has no password.
    expect(screen.queryByLabelText(t('share.password'))).toBeNull();
    expect(screen.getByText(t('share.signedNoPassword'))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('share.create') }));

    const code = (await screen.findByRole('textbox', { name: t('share.embedCode') })) as HTMLTextAreaElement;
    expect(server.to('POST /api/dashboards/sales/links')[0]!.body).toEqual({
      expires_days: 30,
      embed: { sites: ['https://portal.example.com', 'https://*.example.com'], signed: true },
    });
    expect(code.value).toContain('<script src="https://dash.example.org/embed.js"></script>');
    expect(code.value).toContain(`Statzy.embed("#dashboard", { url: "https://dash.example.org/embed/${TOKEN}", label: "Sales \\"2026\\"", jwt: "TOKEN" });`);
    expect((screen.getByRole('textbox', { name: t('share.secret') }) as HTMLInputElement).value).toBe('the-secret-0123456789');
    expect(screen.getByText(t('share.onceSigned'))).toBeTruthy();
    // The example fixes the dashboard's first filter.
    expect(document.querySelector('.share-code')?.textContent).toContain('new SignJWT({ params: { region: "…" } })');
    await user.click(screen.getByRole('button', { name: t('share.createdDone') }));
    expect(screen.queryByRole('textbox', { name: t('share.secret') })).toBeNull();
  });
});

describe('SharePanel of an archived dashboard', () => {
  it('lists its links to revoke them, says they open again on restoring it, and makes no new one', async () => {
    const link = { prefix: 'sl_abcdefgh', label: 'Leaked', created_by: 'Ana', created_at: new Date().toISOString(), expires_at: null, password: false, last_used_at: null, uses: 3, status: 'active', embed_sites: [], signed: false };
    const server = fakeServer({
      'GET /api/dashboards/sales/links': () => ({ enabled: true, url_base: 'https://dash.example.org/s/', embed_base: 'https://dash.example.org/embed/', links: [link] }),
      'DELETE /api/dashboards/sales/links/sl_abcdefgh': () => ({ ok: true }),
    });
    render(
      <>
        <ConfirmHost />
        <SharePanel name="sales" title="Sales" filters={[]} published archived created={null} onCreated={() => {}} onDismiss={() => {}} />
      </>,
    );
    const user = userEvent.setup({ delay: null });
    await screen.findByText('Leaked');
    expect(screen.getByText(t('share.archived'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('share.create') })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('share.revoke') }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: t('share.revoke') }));
    await waitFor(() => expect(server.to('DELETE /api/dashboards/sales/links/sl_abcdefgh')).toHaveLength(1));
  });
});

describe('the code for a site', () => {
  it('loads the platform’s embed script and makes one call, without a token for a link that needs none', () => {
    const code = embedCode(`https://dash.example.org/embed/${TOKEN}`, 'Sales</script>', false);
    expect(code).toContain('<script src="https://dash.example.org/embed.js"></script>');
    expect(code).toContain(`url: "https://dash.example.org/embed/${TOKEN}"`);
    expect(code).not.toContain('jwt');
    // A title cannot end the script it sits in.
    expect(code).not.toContain('Sales</script>');
  });
});

describe('the embed script', () => {
  it('puts the frame in the element, fits its height, tells the site what happens, and sets filters', () => {
    new Function(EMBED_SCRIPT)();
    const host = document.body.appendChild(document.createElement('div'));
    const heard: unknown[] = [];
    const embedded = (window as unknown as { Statzy: { embed: (el: Element, o: object) => { element: HTMLIFrameElement; setFilters(v: object): void; destroy(): void } } }).Statzy.embed(host, {
      url: `https://dash.example.org/embed/${TOKEN}`,
      jwt: 'head.body.sig',
      filters: { period: 'last_7_days', country: ['ES', 'PT'] },
      theme: 'dark',
      title: false,
      onReady: (r: unknown) => heard.push(['ready', r]),
      onHeight: (h: unknown) => heard.push(['height', h]),
      onFilters: (f: unknown) => heard.push(['filters', f]),
    });
    const frame = embedded.element;
    expect(host.querySelector('iframe')).toBe(frame);
    expect(frame.src).toBe(`https://dash.example.org/embed/${TOKEN}?period=last_7_days&country=ES&country=PT&theme=dark&title=0#jwt=head.body.sig`);
    const from = (data: unknown, origin = 'https://dash.example.org', source: Window | null = frame.contentWindow) =>
      window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
    from({ type: 'pt-embed-ready', filters: { period: 'last_7_days' } });
    from({ type: 'pt-embed-height', height: 812 });
    from({ type: 'pt-embed-filters', filters: { period: 'this_month' } });
    // Another origin, or another window, is not heard.
    from({ type: 'pt-embed-height', height: 1 }, 'https://elsewhere.example.com');
    from({ type: 'pt-embed-height', height: 2 }, 'https://dash.example.org', window);
    expect(heard).toEqual([
      ['ready', { filters: { period: 'last_7_days' } }],
      ['height', 812],
      ['filters', { period: 'this_month' }],
    ]);
    expect(frame.style.height).toBe('812px');
    const posted = vi.spyOn(frame.contentWindow!, 'postMessage');
    embedded.setFilters({ country: 'FR' });
    expect(posted).toHaveBeenCalledWith({ type: 'pt-embed-set-filters', filters: { country: 'FR' } }, 'https://dash.example.org');
    embedded.destroy();
    expect(host.querySelector('iframe')).toBeNull();
  });
});

describe('an embedded dashboard and its site', () => {
  it('says it is ready and how its filters change, and takes the filters the viewer could set, never a fixed one', async () => {
    history.replaceState(null, '', `/embed/${TOKEN}#jwt=head.body.sig`);
    fakeServer({
      [`GET /api/shared/${TOKEN}`]: () => ({ ...shared, fixed: ['country'] }),
      [`GET /api/shared/${TOKEN}/data`]: data,
    });
    // The site's window: another window, whose messages the page hears.
    const site = document.body.appendChild(document.createElement('iframe')).contentWindow!;
    const toSite = vi.spyOn(site, 'postMessage').mockImplementation(() => undefined);
    Object.defineProperty(window, 'parent', { value: site, configurable: true });
    try {
      render(<SharedView source={{ kind: 'link', token: TOKEN }} theme="light" embed={{ title: true, filters: true }} />);
      await screen.findByRole('combobox', { name: 'Period' });
      await waitFor(() => expect(toSite.mock.calls.some(([m]) => (m as { type: string }).type === 'pt-embed-ready')).toBe(true));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'pt-embed-set-filters', filters: { period: 'this_month', country: 'FR' } }, source: site }));
      await waitFor(() => expect((screen.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement).value).toBe('this_month'));
      const told = toSite.mock.calls.map(([m]) => m as { type: string; filters?: Record<string, unknown> }).filter((m) => m.type === 'pt-embed-filters');
      expect(told.at(-1)!.filters).toMatchObject({ period: 'this_month' });
      // The token fixes the country: the site cannot set it, and is not told it.
      expect(told.at(-1)!.filters).not.toHaveProperty('country');
    } finally {
      Object.defineProperty(window, 'parent', { value: window, configurable: true });
    }
  });
});
