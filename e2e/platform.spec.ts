import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type FrameLocator, type Page } from '@playwright/test';
import { SCRIPTED } from './scripted.js';
import { codeAt, fromBase32, stepOf } from '../src/two-factor.js';
import { startFakeApp } from '../test/support/fake-app.js';
import { SamlIdp } from '../test/support/saml-idp.js';
import { parseAllow, runAgent } from '../src/agents/run.js';

/**
 * One installation, from its first start: the admin sets a password with the
 * one-time link and signs in, names the organization and its team, adds the
 * assistant's key, loads the sample data, filters and publishes the sample
 * dashboard, shares it by link with a password, schedules it by email and
 * reads the test that arrives, asks the (scripted) assistant,
 * selects part of the page, edits it by touching and undoes, switches the
 * language, imports a guide and reads it, and signs out. Each test goes on
 * from the one before.
 */

const BASE_URL = process.env['E2E_BASE_URL'] ?? '';
const RESET_URL = process.env['E2E_RESET_URL'] ?? '';
const ADMIN_EMAIL = process.env['E2E_ADMIN_EMAIL'] ?? '';
/** Where the server leaves the emails it would send, one JSON line each. */
const OUTBOX = process.env['E2E_OUTBOX'] ?? '';
const PASSWORD = 'e2e correct horse battery';
const SHARE_PASSWORD = 'share e2e password';
const DASHBOARD = 'sample-sales';

test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let page: Page;
/** The share link made by one test and opened by the next. */
let shareLink = '';
/** Script files of the web app the signed-in browser downloaded (each page and language is a file of its own). */
const scripts: string[] = [];
const downloaded = (list: string[], file: RegExp) => list.some((url) => file.test(new URL(url).pathname));
/** The Spanish catalog, and the parts of the app only editors' pages use. */
const SPANISH = /^\/assets\/es-[\w-]+\.js$/;
const EDITOR = /^\/assets\/(DashboardView|ChatPanel)-[\w-]+\.js$/;

const newContext = (browser: Browser) => browser.newContext({ baseURL: BASE_URL, locale: 'en-US', timezoneId: 'UTC' });
const frameOf = (p: Page): FrameLocator => p.frameLocator('iframe.dash-frame');

/** The sample dashboard is drawn in its frame: key figures with numbers, a chart and table rows. */
/**
 * Waits until the page's colors settle after a change of theme: two frames,
 * so the transitions the change starts are running, then until they end.
 * Measured earlier, a button half way between themes fails the contrast check.
 */
async function settled(p: Page) {
  await p.evaluate(async () => {
    const win = globalThis as unknown as { requestAnimationFrame(cb: () => void): number; document: { getAnimations(): { finished: Promise<unknown> }[] } };
    await new Promise<void>((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())));
    await Promise.all(win.document.getAnimations().map((a) => a.finished));
  });
}

async function expectSampleDrawn(p: Page) {
  const frame = frameOf(p);
  await expect(frame.locator('.kpi-label', { hasText: 'Revenue' })).toBeVisible();
  await expect(frame.locator('.kpi-value')).toHaveCount(4);
  await expect(frame.locator('.kpi-value').first()).toHaveText(/\d/);
  await expect(frame.locator('.pt-chart canvas, .pt-chart svg').first()).toBeVisible();
  await expect(frame.locator('.pt-table tbody tr').first()).toBeVisible();
}

const isDataRequest = (url: string, period?: string) => {
  const u = new URL(url);
  return u.pathname === `/api/dashboards/${DASHBOARD}/data` && (period === undefined || u.searchParams.get('period') === period);
};

test.beforeAll(async ({ browser }) => {
  expect(BASE_URL, 'the global setup starts the server').not.toBe('');
  context = await newContext(browser);
  context.on('request', (r) => r.resourceType() === 'script' && scripts.push(r.url()));
  page = await context.newPage();
});

test.afterAll(async () => {
  await context?.close();
});

test('the admin chooses a password with the one-time link and signs in', async () => {
  await page.goto(RESET_URL);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await expect(page.getByText(`For ${ADMIN_EMAIL}.`)).toBeVisible();
  await page.getByLabel('New password').fill(PASSWORD);
  await page.getByLabel('Repeat the password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByRole('status')).toContainText('Your password is set');

  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('Wrong email or password.');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  // An English page never downloads the Spanish catalog, and signing in no dashboard editor.
  expect(downloaded(scripts, SPANISH)).toBe(false);
  expect(downloaded(scripts, EDITOR)).toBe(false);
});

test('first run: the admin names the organization and its first team', async () => {
  await page.getByLabel('Organization').fill('Example Company');
  await page.getByLabel('First team').fill('Sales');
  await page.getByRole('button', { name: 'Create and continue' }).click();
  const start = page.getByRole('region', { name: 'Getting started' });
  await expect(start).toBeVisible();
  await expect(start.getByText('Connect your data')).toBeVisible();
});

test("getting started: the assistant's key is added", async () => {
  const start = page.getByRole('region', { name: 'Getting started' });
  await start.getByRole('button', { name: 'Add the key' }).click();
  await start.getByLabel('Anthropic API key').fill('sk-ant-e2e-0123456789abcdef');
  await start.getByRole('button', { name: 'Turn on' }).click();
  await expect(start.getByText('The key works and was saved.')).toBeVisible();
  await start.getByRole('button', { name: 'Done' }).click();
  await expect(start.getByText('The assistant is ready.')).toBeVisible();
});

test('the sample data loads and its dashboard draws in the frame', async () => {
  const start = page.getByRole('region', { name: 'Getting started' });
  // While the steps lead the way, the empty library below says one quiet line instead of a second call to action.
  await expect(page.getByText('No dashboards yet. The steps above lead to the first one.')).toBeVisible();
  const firstData = page.waitForResponse((r) => isDataRequest(r.url()) && r.ok());
  // One click from the steps: the sample data, then its dashboard.
  await start.getByRole('button', { name: 'Try with sample data' }).click();
  await expect(page).toHaveURL(new RegExp(`/d/${DASHBOARD}`));
  await expect(page.getByRole('heading', { name: 'Sample shop sales', level: 1 })).toBeVisible();
  await firstData;
  await expectSampleDrawn(page);
  // The dashboard's page came in its own file, when it was opened.
  expect(downloaded(scripts, EDITOR)).toBe(true);
});

test('an MCP client of the official SDK connects with OAuth: the person allows it, and it calls the tools as them', async () => {
  const { Client, StreamableHTTPClientTransport, UnauthorizedError } = await import('@modelcontextprotocol/client');
  type Provider = import('@modelcontextprotocol/client').OAuthClientProvider;
  // Where the browser comes back with the code: the client's own page on this machine.
  let callback: URLSearchParams | null = null;
  const back = createServer((req, res) => {
    callback = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams;
    res.end('Connected. You can close this window.');
  });
  await new Promise<void>((resolve) => back.listen(0, '127.0.0.1', () => resolve()));
  const redirect = `http://127.0.0.1:${(back.address() as AddressInfo).port}/callback`;
  // What the client keeps between its runs: its registration, its tokens and the verifier of the flow under way.
  const kept: { client?: unknown; tokens?: unknown; verifier?: string; asked?: URL } = {};
  const provider: Provider = {
    get redirectUrl() {
      return redirect;
    },
    get clientMetadata() {
      return { client_name: 'SDK test client', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
    },
    state: () => 'sdk-state',
    clientInformation: () => kept.client as never,
    saveClientInformation: (info) => void (kept.client = info),
    tokens: () => kept.tokens as never,
    saveTokens: (tokens) => void (kept.tokens = tokens),
    redirectToAuthorization: (url) => void (kept.asked = url),
    saveCodeVerifier: (verifier) => void (kept.verifier = verifier),
    codeVerifier: () => kept.verifier ?? '',
  };
  const endpoint = new URL(`${BASE_URL}/mcp`);
  try {
    // Without tokens it learns from the 401 where to sign in, registers itself and asks to send the person there.
    const first = new StreamableHTTPClientTransport(endpoint, { authProvider: provider });
    await expect(new Client({ name: 'sdk-test', version: '1.0.0' }).connect(first)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(kept.asked?.toString()).toMatch(new RegExp(`^${BASE_URL}/oauth/authorize\\?`));
    expect(kept.asked!.searchParams.get('code_challenge_method')).toBe('S256');
    // The person, signed in, allows it for their team; the browser goes back to the client.
    await page.goto(kept.asked!.toString());
    await expect(page.getByText('SDK test client asks to use this platform as you.')).toBeVisible();
    await page.getByRole('button', { name: 'Allow' }).click();
    await expect(page.getByText('Connected. You can close this window.')).toBeVisible();
    expect(callback!.get('state')).toBe('sdk-state');
    await first.finishAuth(callback!);
    // Connected again, with its tokens: the tools answer as the person, in the team they chose.
    const client = new Client({ name: 'sdk-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(endpoint, { authProvider: provider }));
    expect((await client.listTools()).tools.map((x) => x.name)).toContain('get_workspace');
    const workspace = await client.callTool({ name: 'get_workspace', arguments: {} });
    expect((workspace.content as { text: string }[])[0]!.text).toContain('"role":"lead"');
    await client.close();
  } finally {
    back.close();
  }
  await page.goto(`/d/${DASHBOARD}`);
  await expectSampleDrawn(page);
});

test('changing the period asks for the data of that period and draws it', async () => {
  const asked = page.waitForRequest((r) => isDataRequest(r.url(), 'last_7_days'));
  const answered = page.waitForResponse((r) => isDataRequest(r.url(), 'last_7_days'));
  await page.getByLabel('Period').selectOption('last_7_days');
  await asked;
  expect((await answered).ok()).toBe(true);
  // The address keeps the filter, so the view can be passed on as it is.
  await expect(page).toHaveURL(/period=last_7_days/);
  await expect(page.locator('.dash-data [role="status"]')).toContainText('Data as of');
  await expectSampleDrawn(page);
});

test('Download › PDF gives the dashboard as the server draws it, at the period on screen', async () => {
  const asked = page.waitForRequest((r) => r.url().includes(`/api/dashboards/${DASHBOARD}/pdf?`));
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download data' }).click();
  await page.getByRole('menuitem', { name: 'PDF' }).click();
  // The filters and the version on screen go with it.
  expect((await asked).url()).toMatch(/period=last_7_days/);
  const file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/^sample-sales-\d{4}-\d{2}-\d{2}\.pdf$/);
  const path = test.info().outputPath('download.pdf');
  await file.saveAs(path);
  const printed = readFileSync(path);
  expect(printed.subarray(0, 5).toString()).toBe('%PDF-');
  expect(printed.length).toBeGreaterThan(10_000);
  // The menu is ready for another one.
  await expect(page.getByRole('button', { name: 'Download data' })).toBeEnabled();
});

test('without a browser on the server, Download › PDF prints the page with the frame at the sheet’s width', async () => {
  await page.route(`**/api/dashboards/${DASHBOARD}/pdf?*`, (route) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'This server has no browser to print with.', code: 'pdf.unavailable' }) }),
  );
  const frame = page.locator('iframe.dash-frame');
  const before = await frame.evaluate((f) => f.getBoundingClientRect().width);
  // The print dialog is played here: what the frame measures when it opens, then the end of printing.
  // (Written as text: the suite's types know no DOM.)
  await page.evaluate(`
    window.print = () => {
      const f = document.querySelector('iframe.dash-frame');
      const rules = (s) => { try { return Array.from(s.cssRules); } catch { return []; } };
      const landscape = Array.from(document.styleSheets).some((s) => rules(s).some((r) => r.cssText.startsWith('@page') && r.cssText.includes('landscape')));
      window.printedAt = { width: f.getBoundingClientRect().width, page: landscape ? 'landscape' : '' };
      window.dispatchEvent(new Event('afterprint'));
    };
  `);
  await page.getByRole('button', { name: 'Download data' }).click();
  await page.getByRole('menuitem', { name: 'PDF' }).click();
  await expect.poll(() => page.evaluate('window.printedAt ?? null')).not.toBeNull();
  const printedAt = (await page.evaluate('window.printedAt')) as { width: number; page: string };
  expect(printedAt.width).toBe(965);
  expect(printedAt.page).toBe('landscape');
  // And back as it was on screen afterwards.
  await expect.poll(() => frame.evaluate((f) => Math.round(f.getBoundingClientRect().width))).toBe(Math.round(before));
  await page.unroute(`**/api/dashboards/${DASHBOARD}/pdf?*`);
});

test('the draft is published for its owner only, naming the version that was reviewed', async () => {
  const meta = await page.locator('.dash-meta').textContent();
  const reviewed = Number(/Version (\d+)/.exec(meta ?? '')?.[1]);
  expect(reviewed).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Publish' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Only me').check();
  const publishing = page.waitForRequest((r) => r.url().endsWith(`/api/dashboards/${DASHBOARD}/publish`) && r.method() === 'POST');
  await dialog.getByRole('button', { name: 'Publish' }).click();
  expect((await publishing).postDataJSON()).toEqual({ visibility: 'private', version: reviewed });

  await expect(page.getByRole('status').filter({ hasText: 'Published.' })).toBeVisible();
  await expect(page.locator('.dash-titles .tag')).toHaveText('Published');
  await expect(page.locator('.dash-meta')).toContainText('Only me');
  await expectSampleDrawn(page);
});

test('a share link with a password is created', async () => {
  await page.getByRole('button', { name: 'Share' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Share' });
  // Its owner sees who it is for and who edits it, above the links.
  await expect(panel.getByRole('heading', { name: 'Who sees and edits it' })).toBeVisible();
  await expect(panel.getByText('Only you see the published version.')).toBeVisible();
  await panel.getByLabel('Password (optional)').fill(SHARE_PASSWORD);
  await panel.getByRole('button', { name: 'Create link' }).click();
  const created = panel.getByLabel('New link');
  await expect(created).toHaveValue(/\/s\/\S+$/);
  shareLink = await created.inputValue();
  await expect(panel.getByText('Copy it now: it is not shown again.')).toBeVisible();
});

test('a delivery by email is scheduled, and a test of it arrives with the dashboard as PDF', async () => {
  const panel = page.getByRole('tabpanel', { name: 'Share' });
  await expect(panel.getByRole('heading', { name: 'Send by email' })).toBeVisible();
  await panel.getByRole('button', { name: 'Schedule a delivery' }).click();
  // Weekly on Monday at 8:00, for the person scheduling it, to start with.
  await expect(panel.getByRole('checkbox', { name: /admin/ })).toBeChecked();
  // The form's own period: the share panel also has the readers' (ReadsPanel).
  await panel.locator('.schedule-form').getByLabel('Period').selectOption('last_7_days');
  await panel.getByLabel('Attach the dashboard as PDF').check();
  // The data in a format the excel plugin adds, next to CSV.
  await panel.getByRole('checkbox', { name: 'Attach the data as' }).check();
  await panel.getByLabel('Format of the data').selectOption('xlsx');
  await panel.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(panel.getByText('Delivery saved.')).toBeVisible();
  await expect(panel.getByRole('listitem').filter({ hasText: 'Every Monday at 08:00' })).toContainText('Last 7 days');
  await expect(panel.getByRole('listitem').filter({ hasText: 'Every Monday at 08:00' })).toContainText('with PDF and the data in Excel');
  await panel.getByRole('button', { name: 'Send me a test' }).click();
  // The server prints the dashboard in its own headless browser first.
  await expect(panel.getByText('Test sent to your email.')).toBeVisible({ timeout: 30_000 });
  const sent = readFileSync(OUTBOX, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { to: string; subject: string; text: string; html: string; attachments: { filename: string; contentType: string; content: string }[] });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ to: ADMIN_EMAIL, subject: '[Test] Sample shop sales · Last 7 days' });
  // Its key figures, worked out on the server as the page shows them.
  expect(sent[0]!.text).toMatch(/Revenue: \$[\d,.]+/);
  expect(sent[0]!.html).toContain(`/d/${DASHBOARD}?period=last_7_days`);
  // The dashboard printed as a PDF first, then the data.
  const [pdf, ...data] = sent[0]!.attachments;
  expect(pdf).toMatchObject({ contentType: 'application/pdf', filename: expect.stringMatching(/^sample-sales-\d{4}-\d{2}-\d{2}\.pdf$/) });
  const printed = Buffer.from(pdf!.content, 'base64');
  expect(printed.subarray(0, 5).toString()).toBe('%PDF-');
  // Kept with the run's results (dist/e2e-results), to look at.
  writeFileSync(test.info().outputPath('delivery.pdf'), printed);
  expect(data.length).toBeGreaterThan(0);
  expect(data[0]).toMatchObject({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: expect.stringMatching(/\.xlsx$/) });
  expect(Buffer.from(data[0]!.content, 'base64').subarray(0, 2).toString()).toBe('PK');
  expect(sent[0]!.text).toContain('The dashboard is attached as PDF, and its data as Excel.');
});

test('an alert is set on a key figure, says how it stands now, and its test says it holds', async () => {
  const panel = page.getByRole('tabpanel', { name: 'Share' });
  await panel.getByRole('button', { name: 'Set an alert' }).click();
  await panel.getByRole('combobox', { name: 'Figure', exact: true }).selectOption({ label: 'Revenue' });
  await panel.getByRole('combobox', { name: 'When it', exact: true }).selectOption('above');
  await panel.getByRole('spinbutton', { name: 'Threshold', exact: true }).fill('0');
  // Checked against the data as it is now, before it is saved.
  await expect(panel.getByText(/^Now: Revenue: \$[\d,.]+ — it holds$/)).toBeVisible();
  await panel.getByRole('button', { name: 'Set alert', exact: true }).click();
  await expect(panel.getByText('Alert saved.')).toBeVisible();
  const item = panel.getByRole('listitem').filter({ hasText: 'Revenue is above 0' });
  await expect(item).toContainText('Every hour');
  await expect(item).toContainText('Not checked yet');
  await item.getByRole('button', { name: 'Send me a test' }).click();
  await expect(panel.getByText('Test sent to your email.')).toBeVisible({ timeout: 30_000 });
  const last = JSON.parse(readFileSync(OUTBOX, 'utf8').trim().split('\n').at(-1)!) as { to: string; subject: string; text: string };
  expect(last).toMatchObject({ to: ADMIN_EMAIL, subject: '[Test] ⚠ Revenue is above $0 · Sample shop sales' });
  expect(last.text).toMatch(/⚠ Revenue is above \$0\nRevenue: \$[\d,.]+/);
});

test('the link opens signed out: a wrong password is refused, the right one draws the page', async ({ browser }) => {
  expect(shareLink).not.toBe('');
  const outsider = await newContext(browser);
  const outsiderScripts: string[] = [];
  outsider.on('request', (r) => r.resourceType() === 'script' && outsiderScripts.push(r.url()));
  try {
    const shared = await outsider.newPage();
    await shared.goto(shareLink);
    await expect(shared.getByRole('heading', { name: 'This link has a password' })).toBeVisible();
    await shared.getByLabel('Password').fill('not the password');
    await shared.getByRole('button', { name: 'Open' }).click();
    await expect(shared.getByRole('alert')).toBeVisible();
    await expect(shared.getByRole('heading', { name: 'This link has a password' })).toBeVisible();

    await shared.getByLabel('Password').fill(SHARE_PASSWORD);
    await shared.getByRole('button', { name: 'Open' }).click();
    await expect(shared.getByRole('heading', { name: 'Sample shop sales', level: 1 })).toBeVisible();
    await expectSampleDrawn(shared);
    // Nobody is signed in there: the app's own pages are not reachable from it.
    expect((await shared.request.get('/api/me')).status()).toBe(401);
    // A shared page downloads what draws it, not the dashboard editor nor the assistant.
    expect(downloaded(outsiderScripts, EDITOR)).toBe(false);
  } finally {
    await outsider.close();
  }
});

test('a link other sites may show draws inside a page of such a site, and its frame takes the dashboard’s height', async ({ browser }) => {
  // Another site, at another origin: a server of its own on this computer, whose page pastes the code as it was given.
  let html = '';
  const other = createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
  const SITE = `http://localhost:${(other.address() as AddressInfo).port}`;
  const panel = page.getByRole('tabpanel', { name: 'Share' });
  await panel.getByRole('checkbox', { name: 'Let other sites show it' }).check();
  await panel.getByRole('textbox', { name: 'Sites that may show it' }).fill(SITE);
  await panel.getByRole('button', { name: 'Create link' }).click();
  const code = await panel.getByRole('textbox', { name: 'Code for the site' }).inputValue();
  // The platform's embed script, and one call with the link.
  expect(code).toMatch(/<script src="http:\/\/[^"]+\/embed\.js"><\/script>/);
  expect(code).toMatch(/Statzy\.embed\("#dashboard", \{ url: "http:\/\/[^"]+\/embed\/sl_[\w-]{32}"/);
  await panel.getByRole('button', { name: 'Done' }).click();
  html = `<!doctype html><title>Intranet</title><h1>Reports</h1>${code}`;
  const site = await newContext(browser);
  try {
    const host = await site.newPage();
    await host.goto(`${SITE}/reports`);
    const embedded = host.frameLocator('#dashboard iframe');
    await expect(embedded.getByRole('heading', { name: 'Sample shop sales', level: 1 })).toBeVisible();
    // The dashboard draws in its own frame inside it, which that site may show too.
    await expect(embedded.frameLocator('iframe.dash-frame').getByText('Revenue').first()).toBeVisible();
    await expect
      .poll(() =>
        host.locator('#dashboard iframe').evaluate((el) => {
          // The e2e project has no DOM types: the frame's height as the site's code set it.
          const f = el as unknown as { style: { height: string } };
          return parseInt(f.style.height || '0', 10);
        }),
      )
      .toBeGreaterThan(600);
  } finally {
    await site.close();
    other.close();
  }
});

test('the assistant answers a turn (a scripted model, without the API)', async () => {
  await page.getByRole('button', { name: 'Assistant' }).click();
  const input = page.getByPlaceholder('Ask for a change or a figure…');
  await input.fill('Is there anything to change on this page?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(SCRIPTED.first)).toBeVisible();
  await expect(page.getByText(SCRIPTED.answer)).toBeVisible();
  // The turn is over: a new message can be sent.
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  // The side panel closes; the conversation stays alive behind it.
  await page.getByRole('button', { name: 'Assistant' }).click();
  await expect(page.getByPlaceholder('Ask for a change or a figure…')).toBeHidden();
});

test('the assistant looks at the dashboard, drawn on the server, and its pictures show in its steps', async () => {
  await page.getByRole('button', { name: 'Assistant' }).click();
  const input = page.getByPlaceholder('Ask for a change or a figure…');
  await input.fill(`${SCRIPTED.lookWords}?`);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(SCRIPTED.look)).toBeVisible();
  await expect(page.getByText(SCRIPTED.answer).last()).toBeVisible({ timeout: 30_000 });
  // The steps of the turn fold once it ends: opened, they show what the assistant saw.
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  const steps = page.locator('details.chat-steps').last();
  await expect(steps).not.toHaveAttribute('open');
  await steps.locator('summary').click();
  await expect(steps.getByText('Look at the dashboard')).toBeVisible();
  const picture = steps.getByRole('link', { name: /What the assistant saw \(1 of \d\)/ });
  await expect(picture).toBeVisible();
  // A real picture of the page, served to the person who owns the conversation.
  await expect
    .poll(() =>
      picture.locator('img').evaluate((el) => {
        // The e2e project has no DOM types: what an image says about itself.
        const img = el as unknown as { complete: boolean; naturalWidth: number };
        return img.complete && img.naturalWidth;
      }),
    )
    .toBe(1280);
  await page.getByRole('button', { name: 'Assistant' }).click();
  await expect(input).toBeHidden();
});

test('a part of the page is selected and says where its data comes from', async () => {
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Select a part' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Click any part of the dashboard' })).toBeVisible();
  await frameOf(page).locator('.kpi-value').first().click();
  const card = page.getByRole('tabpanel', { name: 'Selection' });
  await expect(card).toBeVisible();
  await expect(card).toContainText('dataset sample_sales_totals');
  // Selecting ends with the click: the strip says so no more.
  await expect(page.getByRole('status').filter({ hasText: 'Click any part of the dashboard' })).toBeHidden();
  await page.getByRole('button', { name: 'Close the panel' }).click();
  await expect(card).toBeHidden();
});

test('editing by touching saves drafts that undo and redo, with the buttons and the keys', async () => {
  // The studio's three columns: the outline has a column of its own from 1480 px (MEDIA.outlineFolds).
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1600, height: 900 });
  try {
    await page.getByRole('button', { name: 'Edit' }).click();
    // Editing is always on the latest draft.
    await expect(page).toHaveURL(/version=draft/);
    const outline = page.getByRole('complementary', { name: 'Outline' });
    const stores = outline.getByRole('button', { name: /Stores/ });
    await expect(stores).toContainText('Full');
    await stores.click();
    const block = page.getByRole('tabpanel', { name: 'Block' });
    await block.getByRole('radiogroup', { name: 'Width' }).getByRole('radio', { name: '1/2' }).click();
    const status = page.locator('.edit-status');
    await expect(status).toHaveText(/Saved as version \d+/);
    await expect(stores).toContainText('1/2');

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(stores).toContainText('Full');
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(stores).toContainText('1/2');
    await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
    // Ctrl+Z outside a text field undoes as well.
    await page.locator('.dash-body h1').click();
    await page.keyboard.press('Control+z');
    await expect(stores).toContainText('Full');
    await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();

    await page.getByRole('button', { name: 'Done' }).click();
    await expect(outline).toBeHidden();
  } finally {
    await page.setViewportSize(size);
  }
  await expectSampleDrawn(page);
});

test('a block is added by hand from the library: drawn with sample data first, then on the page’s data, its settings beside it', async () => {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1600, height: 900 });
  try {
    await page.getByRole('button', { name: 'Edit' }).click();
    const outline = page.getByRole('complementary', { name: 'Outline' });
    // The palette's tiles: a component opens the library on it.
    await outline.locator('.block-tile', { hasText: 'Bar chart' }).click();
    const library = page.getByRole('dialog', { name: 'Components' });
    // The component in focus is drawn with its sample data, in the dashboard's frame.
    await expect(library.frameLocator('iframe.block-library-preview').locator('.pt-chart canvas, .pt-chart svg').first()).toBeVisible();
    await library.getByRole('textbox', { name: 'Block name' }).fill('Sales by store');
    await library.getByRole('combobox', { name: 'Data' }).selectOption('source:stores');
    await library.getByRole('button', { name: 'Add to the page' }).click();
    await expect(library).toBeHidden();
    await expect(page.locator('.edit-status')).toHaveText(/Saved as version \d+/);
    await expect(outline.getByRole('button', { name: /Sales by store/ })).toBeVisible();
    // It is picked, its settings open beside it, and it draws on the page's data.
    await expect(page.getByRole('tabpanel', { name: 'Block' })).toBeVisible();
    await expect(frameOf(page).locator('section[data-block="Sales by store"]').locator('.pt-chart canvas, .pt-chart svg').first()).toBeVisible();
    // A text is written in a box with the marks of a chat, figures of the data in braces, and goes in as the page's own elements.
    await outline.locator('.block-tile', { hasText: 'Text' }).click();
    const writing = page.getByRole('dialog', { name: 'Write a text' });
    await writing.getByLabel('Title (optional)').fill('Notes');
    await writing.getByLabel('Text', { exact: true }).fill('Revenue so far: **{{totals.revenue|money0}}**.\n\n- Ask the stores for their week\n- Prices on the [shop](https://shop.example.com/prices)');
    await writing.getByRole('button', { name: 'Add text' }).click();
    await expect(outline.locator('.outline-label', { hasText: /^Notes$/ })).toBeVisible();
    const notes = frameOf(page).locator('section[data-block="Notes"]');
    await expect(notes.locator('strong')).toHaveText(/^\$[\d,]+$/);
    await expect(notes.getByRole('link', { name: 'shop' })).toBeVisible();
    // Undo takes them away again, one at a time.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(outline.getByRole('button', { name: /Sales by store/ })).toBeHidden();
    await page.getByRole('button', { name: 'Done' }).click();
  } finally {
    await page.setViewportSize(size);
  }
  await expectSampleDrawn(page);
});

test('with no room for three columns (a 1024 px window), the studio folds its outline and floats the block’s properties beside the canvas', async () => {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1024, height: 768 });
  try {
    await page.getByRole('button', { name: 'Edit' }).click();
    // Nothing is picked yet: no panel over the canvas.
    await expect(page.getByRole('tabpanel', { name: 'Block' })).toBeHidden();
    const fold = page.getByRole('button', { name: /^Outline · \d+ blocks$/ });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await fold.click();
    const outline = page.getByRole('complementary', { name: 'Outline' });
    await outline.getByRole('button', { name: /Stores/ }).click();
    const block = page.getByRole('tabpanel', { name: 'Block' });
    await expect(block).toBeVisible();
    // The properties are on screen, beside the canvas, and Done stays in reach above them.
    const box = (await page.locator('aside.inspector').boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(100);
    expect(box.y + box.height).toBeLessThanOrEqual(768);
    expect(box.x + box.width).toBeLessThanOrEqual(1024);
    await expect(page.getByRole('button', { name: 'Done' })).toBeInViewport();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(block).toBeHidden();
  } finally {
    await page.setViewportSize(size);
  }
  await expectSampleDrawn(page);
});

test('two people edit the same draft: each sees the other, the block they work on, and the other’s changes as they are saved', async ({ browser }) => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  const origin = { origin: new URL(BASE_URL).origin };
  // Luis joins the team as an editor (the invitation arrives in the outbox), and may edit the dashboard.
  await page.request.post(`/api/admin/teams/${team}/invitations`, { headers: origin, data: { email: 'luis@example.com', role: 'editor' } });
  const token = [...readFileSync(OUTBOX, 'utf8').matchAll(/invite\/([A-Za-z0-9_-]+)/g)].at(-1)![1]!;
  const luisContext = await newContext(browser);
  // The studio's outline has a column of its own from 1480 px (MEDIA.outlineFolds): both work in a wide window.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1600, height: 900 });
  try {
    expect((await luisContext.request.post(`/api/invitations/${token}/accept`, { headers: origin, data: { name: 'Luis Gil', password: PASSWORD } })).status()).toBe(200);
    expect((await page.request.put(`/api/dashboards/${DASHBOARD}/access`, { headers: origin, data: { grants: [{ email: 'luis@example.com', can_edit: true }] } })).status()).toBe(200);
    const luis = await luisContext.newPage();
    await luis.setViewportSize({ width: 1600, height: 900 });
    for (const p of [page, luis]) {
      await p.goto(`/d/${DASHBOARD}?version=draft`);
      await p.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(frameOf(p).locator('.pt-block').first()).toBeVisible();
    }
    // Each sees the other, editing.
    await expect(page.getByRole('group', { name: 'Also on this draft' }).getByText('Luis Gil is editing')).toBeAttached({ timeout: 10_000 });
    await expect(luis.getByRole('group', { name: 'Also on this draft' }).getByText(/is editing/)).toBeAttached({ timeout: 10_000 });

    // Luis works on a block: it is marked with his name on the other page.
    const stores = (p: Page) => p.getByRole('complementary', { name: 'Outline' }).getByRole('button', { name: /Stores/ });
    await stores(luis).click();
    await expect(frameOf(page).locator('.pt-block.pt-other')).toHaveAttribute('data-other-label', 'Luis Gil editing', { timeout: 10_000 });

    // The admin changes another block: Luis's page reads it by itself, and says who.
    await page.getByRole('complementary', { name: 'Outline' }).getByRole('button', { name: /Revenue by day/ }).click();
    await page.getByRole('tabpanel', { name: 'Block' }).getByRole('radiogroup', { name: 'Width' }).getByRole('radio', { name: '1/2' }).click();
    await expect(page.locator('.edit-status')).toHaveText(/Saved as version \d+/);
    await expect(luis.getByRole('group', { name: 'Also on this draft' }).getByRole('status')).toHaveText(/changed the page/, { timeout: 10_000 });
    await expect(luis.getByRole('complementary', { name: 'Outline' }).getByRole('button', { name: /Revenue by day/ })).toContainText('1/2');

    // Both on one block at once: the admin widens it, Luis, before he sees that, removes it; he is asked, and keeps theirs.
    await stores(page).click();
    await page.getByRole('tabpanel', { name: 'Block' }).getByRole('radiogroup', { name: 'Width' }).getByRole('radio', { name: '1/3' }).click();
    await expect(page.locator('.edit-status')).toHaveText(/Saved as version \d+/);
    await luis.getByRole('tabpanel', { name: 'Block' }).getByRole('button', { name: 'Remove' }).click();
    const asked = luis.getByRole('alertdialog');
    await expect(asked).toContainText(/changed the block “?"?Stores/);
    await asked.getByRole('button', { name: 'Keep their change' }).click();
    await expect(luis.locator('.edit-status')).toHaveText('Their change stays: yours was not saved.');
    await expect(stores(luis)).toContainText('1/3');

    await page.getByRole('button', { name: 'Done' }).click();
  } finally {
    await luisContext.close();
    await page.setViewportSize(size);
  }
});

test('as an animated summary the page plays scene after scene, is moved through with its controls, and passes an accessibility check', async () => {
  const pickFormat = async (name: RegExp) => {
    await page.getByRole('button', { name: 'Edit' }).click();
    // While editing, the look has its own button in the bar: the side panel opens when it is asked for.
    await page.getByRole('button', { name: 'Look', exact: true }).click();
    await page.getByRole('radio', { name }).click();
    await expect(page.locator('.edit-status')).toHaveText(/Saved as version \d+/);
    await page.getByRole('button', { name: 'Done' }).click();
  };
  await pickFormat(/Animated summary/);
  const frame = frameOf(page);
  const controls = frame.getByRole('group', { name: 'Animated summary' });
  await expect(controls).toBeVisible();
  // Its five blocks are five scenes, one shown at a time, and it plays by itself.
  await expect(controls.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(frame.locator('.pt-block')).toHaveCount(5);
  await expect(frame.locator('.pt-block.pt-scene-on')).toHaveCount(1);
  await controls.getByRole('button', { name: 'Pause' }).click();
  const scene = async () => Number(/Scene (\d) of 5/.exec((await controls.locator('.pt-player-count').textContent()) ?? '')?.[1]);
  const at = await scene();
  await controls.getByRole('button', { name: 'Next scene' }).click();
  await expect(controls.locator('.pt-player-count')).toHaveText(`Scene ${Math.min(at + 1, 5)} of 5`);
  await controls.getByRole('button', { name: 'Previous scene' }).click();
  await expect(controls.locator('.pt-player-count')).toHaveText(`Scene ${at} of 5`);

  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await settled(page);
    const result = await new AxeBuilder({ page }).include('iframe.dash-frame').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(result.violations.map((v) => `${theme}: ${v.id} at ${v.nodes.map((n) => n.target.join(' ')).join('; ')}`)).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null });

  // Editing shows every scene, still, one under another; back to a panel, it is the sample as it was.
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(frame.locator('.pt-player')).toBeHidden();
  await expect(frame.locator('.pt-block').last()).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await pickFormat(/^Panel/);
  await expectSampleDrawn(page);
});

test('a page made outside the platform is uploaded, reads the team’s data in its sandbox, and a lead allows it', async () => {
  const html = `<!doctype html><html><head><title>Outside report</title>
<script type="application/json" id="platform">{"data": {"totals": {"dataset": "sample_sales_totals"}}, "sites": ["https://cdn.example.com"]}</script>
</head><body><h1>Outside report</h1><p id="orders">waiting</p>
<script>platform.onData(function (s) { document.getElementById('orders').textContent = 'Orders: ' + s.data.totals.rows[0].orders + ' · ' + (window.origin === 'null' ? 'sandboxed' : 'open'); });</script>
</body></html>`;
  // The tests after this one go on from where the one before left the page.
  const before = page.url();
  await page.goto('/');
  await page.locator('.page-upload input[type="file"][accept*=".html"]').setInputFiles({ name: 'outside.html', mimeType: 'text/html', buffer: Buffer.from(html) });
  await expect(page).toHaveURL(/\/d\/outside-report\?version=draft$/);
  const frame = page.frameLocator('iframe.page-frame');
  await expect(frame.locator('#orders')).toHaveText(/^Orders: \d+ · sandboxed$/);
  // Nothing in it to select, to edit by touching or to picture: Edit opens its files.
  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Select a part' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Edit' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Page' });
  await expect(panel.getByRole('heading', { name: 'Runs closed' })).toBeVisible();
  await expect(panel.getByText('https://cdn.example.com')).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    // The page takes the theme a moment later, and its colors fade into it: measured once they settle.
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await settled(page);
    const result = await new AxeBuilder({ page }).include('.inspector').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(result.violations.map((v) => `${theme}: ${v.id} at ${v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join('; ')}`)).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null });
  await panel.getByRole('button', { name: 'Allow it' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Allow it' }).click();
  await expect(panel.getByRole('heading', { name: 'Allowed' })).toBeVisible();
  await expect(page.locator('iframe.page-frame')).toHaveAttribute('sandbox', /allow-popups/);
  await expect(frame.locator('#orders')).toHaveText(/^Orders: \d+ · sandboxed$/);
  await page.goto(before);
  await expectSampleDrawn(page);
});

test('the interface switches to Spanish, keeps it after a reload, and back to English', async () => {
  const person = page.locator('button.person');
  expect(downloaded(scripts, SPANISH)).toBe(false);
  await person.click();
  await page.getByRole('menuitemradio', { name: 'Español' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Español' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('Idioma')).toBeVisible();
  // Spanish is a file of its own, downloaded when it is picked.
  expect(downloaded(scripts, SPANISH)).toBe(true);
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(page.getByRole('button', { name: 'Compartir' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Más acciones' })).toBeVisible();
  // The draft edited above was not published again.
  await expect(page.locator('.dash-titles .tag')).toHaveText('Cambios sin publicar');
  await expectSampleDrawn(page);

  await person.click();
  await page.getByRole('menuitemradio', { name: 'English' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Share' })).toBeVisible();
});

test('a skill folder imported as a guide reads in its reader: the tree, a link to a file, a search', async () => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  const folder = [
    {
      path: 'orders-guide/SKILL.md',
      text: '---\nname: orders-guide\ndescription: Use when someone asks how orders are counted\n---\n\n# Orders guide\n\nRead `references/order-rules.md` first. Queries are in `sql/`.\n',
    },
    {
      path: 'orders-guide/references/order-rules.md',
      text: '# Order rules\n\n## Valid order\n\nAn order counts once it is paid.\n\n## Refunds\n\nA refund within 30 days cancels the order.\n\n## Channels\n\nOnline and stores.\n',
    },
    { path: 'orders-guide/sql/orders.sql', text: '-- Orders by day\nSELECT day, count() FROM orders GROUP BY day\n' },
    { path: 'orders-guide/notes/draft.md', text: '# Draft\n\nOld notes.\n' },
  ];
  const imported = await page.request.post(`/api/admin/teams/${team}/guides/import`, { data: { files: folder }, headers: { origin: new URL(BASE_URL).origin } });
  expect(imported.ok()).toBe(true);

  await page.goto(`/admin/t/${team}?tab=guides`);
  // A light row per guide: the whole row opens it, the other actions wait in its menu.
  const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Open orders-guide' }) });
  await expect(row).toContainText('3 files');
  await expect(row.getByRole('link', { name: '1 not mentioned' })).toHaveAttribute('href', /guide=orders-guide&show=unmentioned$/);
  await row.getByRole('button', { name: 'Actions for orders-guide' }).click();
  await expect(page.getByRole('menuitem', { name: 'Replace with folder…' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Open orders-guide' }).click();
  await expect(page.getByText('Use when someone asks how orders are counted')).toBeVisible();
  const tree = page.getByRole('tree', { name: 'Files of the guide' });
  await expect(tree.getByRole('treeitem', { name: /^SKILL\.md/ })).toHaveAttribute('aria-selected', 'true');
  // Nothing names the draft: it is marked, to prune it.
  await expect(tree.getByRole('treeitem', { name: /^draft\.md/ })).toContainText('Not mentioned by any other file of the guide');

  // Words naming a file of the guide open it.
  await page.getByRole('link', { name: 'references/order-rules.md' }).click();
  await expect(page).toHaveURL(/file=references\/order-rules\.md/);
  await expect(page.getByRole('heading', { name: /Refunds/ })).toBeVisible();
  await expect(page.getByText('the assistant reads it whole')).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /^order-rules\.md/ })).toHaveAttribute('aria-selected', 'true');

  // A search inside the files goes to the line it found.
  await page.getByRole('group', { name: 'Look in' }).getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('searchbox').fill('refund days');
  await page.getByRole('button', { name: /A refund within 30 days/ }).click();
  await expect(page.locator('.md [data-line="9"]')).toHaveText('A refund within 30 days cancels the order.');
  await expect(page.locator('.md [data-line="9"]')).toBeInViewport();

  await page.getByRole('link', { name: 'Back to guides' }).click();
  await expect(page.getByRole('link', { name: 'Open orders-guide' })).toBeVisible();
});

test('a question scheduled for the analysis assistant runs when asked, and its answer arrives by email because it holds', async () => {
  await page.goto('/analysis');
  await page.getByRole('button', { name: 'Scheduled' }).click();
  const panel = page.getByRole('complementary', { name: 'Scheduled questions' });
  await panel.getByRole('button', { name: 'Schedule a question' }).click();
  await panel.getByRole('textbox', { name: 'Question' }).fill('Are returns too high this week?');
  await panel.getByRole('checkbox', { name: 'Send it only when something holds' }).check();
  await panel.getByRole('textbox', { name: 'Send it only when' }).fill('returns go above 5 %');
  await panel.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(panel.getByText('Scheduled question saved.')).toBeVisible();
  await panel.getByRole('button', { name: 'Run now' }).click();
  await expect(panel.getByText(/It runs within a minute/)).toBeVisible();
  // This suite's server checks every second; the scripted assistant finds that it holds.
  const alerts = () =>
    readFileSync(OUTBOX, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { to: string; subject: string; text: string })
      .filter((m) => m.subject === '⚠ Investigation: Are returns too high this week?');
  await expect.poll(() => alerts().length, { timeout: 20_000 }).toBe(1);
  const [mail] = alerts();
  expect(mail).toMatchObject({ to: ADMIN_EMAIL });
  expect(mail!.text).toContain(`⚠ ${SCRIPTED.holds}`);
  expect(mail!.text).toContain(SCRIPTED.conclusion);
  expect(mail!.text).toContain('It is sent only when: returns go above 5 %');
  // The answer is one of the person's conversations, linked from the list.
  await page.reload();
  await page.getByRole('button', { name: 'Scheduled' }).click();
  await expect(panel.getByText(/Last answer .*: sent\./)).toBeVisible();
  await panel.getByRole('link', { name: 'Open it' }).click();
  await expect(page.getByText(SCRIPTED.conclusion)).toBeVisible();
});

test('a block gets a comment and a reply in the side panel, and the thread is resolved', async () => {
  await page.goto(`/d/${DASHBOARD}`);
  await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await page.getByRole('button', { name: 'New comment' }).click();
  await page.getByRole('combobox', { name: 'New comment' }).fill('Is this the whole month?');
  await page.getByRole('button', { name: 'Send' }).click();
  const thread = page.getByRole('article', { name: /^Thread started by/ });
  await expect(thread.getByText('Is this the whole month?')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Comments: 1 open' })).toBeVisible();
  await thread.getByRole('button', { name: 'Reply' }).click();
  await page.getByRole('combobox', { name: 'Reply' }).fill('Yes, up to yesterday.');
  await thread.getByRole('button', { name: 'Send' }).click();
  await expect(thread.getByText('Yes, up to yesterday.')).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await settled(page);
    const result = await new AxeBuilder({ page }).include('.comments-panel').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(result.violations.map((v) => `${theme}: ${v.id} at ${v.nodes.map((n) => n.target.join(' ')).join('; ')}`)).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null });
  await thread.getByRole('button', { name: 'Resolve' }).click();
  await expect(page.getByText(/^No open comments\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Comments', exact: true })).toBeVisible();
});

test('a team lead connects another application and decides which of its tools the assistant may read', async () => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  // A pretend CRM behind an MCP server, wanting a key in X-API-Key.
  const fake = await startFakeApp();
  try {
    await page.goto(`/admin/t/${team}?tab=apps`);
    await page.getByRole('button', { name: 'Add an application' }).click();
    await page.getByLabel('Name', { exact: true }).fill('crm');
    await page.getByLabel('Address of the MCP server').fill(fake.url);
    await page.getByLabel('What it is (the assistant reads it)').fill('Customers and contracts');
    await page.getByLabel('Header for the key').fill('X-API-Key');
    await page.getByLabel('Value of the header').fill('wrong-key');
    await page.getByRole('button', { name: 'Connect and read its tools' }).click();
    await expect(page.getByText('The server refused the key: check the header and its value.')).toBeVisible();
    await page.getByLabel('Value of the header').fill('test-key');
    await page.getByRole('button', { name: 'Connect and read its tools' }).click();
    await expect(page.getByText(/Connected\. Tools it offers: 5\./)).toBeVisible();
    await expect(page.getByText('Tools to decide about: 5')).toBeVisible();
    // Nothing is used until a lead decides; the server's hint is only a suggestion.
    const tools = page.getByRole('table', { name: 'Tools of crm' });
    const row = tools.getByRole('row').filter({ hasText: 'find_customer' });
    await expect(row.getByText('To decide')).toBeVisible();
    await expect(row.getByText('The server suggests: Read')).toBeVisible();
    await row.getByRole('combobox', { name: 'Decision about find_customer' }).selectOption('read');
    await row.getByRole('button', { name: /Save find_customer/ }).click();
    await expect(row.getByText('Enabled', { exact: true })).toBeVisible();
    await expect(page.getByText('Tools to decide about: 4')).toBeVisible();
    await expect(page.getByRole('link', { name: /Applications/ })).toContainText('4');
    // Tools the team has no use for, blocked together.
    await page.getByRole('radio', { name: 'To decide (4)' }).click();
    await tools.getByRole('checkbox', { name: 'Select open_tickets' }).check();
    await tools.getByRole('checkbox', { name: 'Select slow_report' }).check();
    await page.getByRole('group', { name: 'Selected: 2' }).getByRole('button', { name: 'Block' }).click();
    await expect(page.getByText('Decided: 2 tools, as Blocked.')).toBeVisible();
    await expect(page.getByText('Tools to decide about: 2')).toBeVisible();
    await page.getByRole('radio', { name: 'All (5)' }).click();

    // An action: the assistant proposes it in the chat, and it runs only when the person confirms it.
    const del = tools.getByRole('row').filter({ hasText: 'delete_customer' });
    await del.getByRole('combobox', { name: 'Decision about delete_customer' }).selectOption('action');
    await del.getByRole('button', { name: /Save delete_customer/ }).click();
    await expect(del.getByText('Enabled, with confirmation')).toBeVisible();
    await page.goto(`/d/${DASHBOARD}`);
    await page.getByRole('button', { name: 'Assistant' }).click();
    await page.getByPlaceholder('Ask for a change or a figure…').fill(`Please ${SCRIPTED.actionWords}`);
    await page.getByRole('button', { name: 'Send' }).click();
    const card = page.getByRole('region', { name: 'crm: delete_customer' });
    await expect(card.getByText('The assistant wants to do this in crm: Delete a customer')).toBeVisible();
    await expect(card.getByText('C-3')).toBeVisible();
    await expect(page.getByText(SCRIPTED.answer).last()).toBeVisible();
    expect(fake.state.calls.some((c) => c.tool === 'delete_customer')).toBe(false);
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      // Colors fade into the other theme: measured once they settle.
      await settled(page);
      const result = await new AxeBuilder({ page }).include('.chat-action').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(result.violations.map((v) => `${theme}: ${v.id} at ${v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join('; ')}`)).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: null });
    await card.getByRole('button', { name: 'Confirm and run' }).click();
    await expect(card.getByText('Done: you confirmed it and it ran.')).toBeVisible();
    expect(fake.state.calls.filter((c) => c.tool === 'delete_customer')).toEqual([{ tool: 'delete_customer', args: { id: 'C-3' } }]);
    await page.getByRole('button', { name: 'Assistant' }).click();
  } finally {
    await fake.close();
  }
});

test('an application of personal accounts: the lead signs in to it as themselves, at the application, and comes back connected', async () => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  // A pretend CRM whose MCP server signs people in (OAuth), each seeing their own customers.
  const fake = await startFakeApp(0, { oauth: { people: { ada: ['C-1'] } } });
  try {
    await page.goto(`/admin/t/${team}?tab=apps`);
    await page.getByRole('button', { name: 'Add an application' }).click();
    await page.getByLabel('Name', { exact: true }).fill('people_crm');
    await page.getByLabel('Address of the MCP server').fill(fake.url);
    await page.getByLabel('What it is (the assistant reads it)').fill('Customers, as each person sees them');
    await page.getByLabel('Who the application sees asking').selectOption('person');
    await page.getByRole('button', { name: 'Connect and read its tools' }).click();
    await expect(page.getByText('Application added. Connect your account in it to read its tools.')).toBeVisible();
    const card = page.locator('.panel').filter({ has: page.getByRole('heading', { name: /people_crm/ }) });
    await expect(card).toContainText('each person’s account (0 connected)');
    await card.getByRole('button', { name: 'Connect my account' }).click();
    // The application's own sign-in page, then back to the platform.
    await page.getByRole('link', { name: 'Sign in as ada' }).click();
    await expect(page).toHaveURL(/\/security\?app=people_crm#apps$|\/security#apps$/);
    await expect(page.getByText('Your account in people_crm is connected.')).toBeVisible();
    const mine = page.getByRole('region', { name: 'Applications' });
    await expect(mine.getByRole('listitem').filter({ hasText: 'people_crm' })).toContainText('Connected');
    // Its tools were read with the lead's account.
    await page.goto(`/admin/t/${team}?tab=apps`);
    await expect(card).toContainText('each person’s account (1 connected)');
    await expect(card.getByRole('table', { name: 'Tools of people_crm' })).toContainText('whoami');
  } finally {
    await fake.close();
  }
});

test('an installation admin installs a plugin from the gallery, and is told it loads at the next start', async () => {
  await page.goto('/admin');
  const installed = page.getByRole('region', { name: 'Plugins', exact: true });
  const gallery = page.getByRole('region', { name: 'Gallery', exact: true });
  // The platform's own plugins, and the gallery's (the repository's, read from disk here).
  await expect(installed.getByRole('row').filter({ hasText: 'Excel' })).toContainText('Comes with the platform');
  const gauge = gallery.getByRole('row').filter({ hasText: 'A figure on a half-circle dial' });
  await expect(gauge).toContainText('Adds components.');
  await gauge.getByRole('button', { name: 'Install' }).click();
  await expect(installed.getByText('Gauge is installed. Start the server again to load it.')).toBeVisible();
  await expect(installed.getByText('gauge 1.0.0, installed')).toBeVisible();
  await expect(gauge).toContainText('Installed');
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id} at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
});

test('an organization admin connects its directory: SCIM adds a person whose group gives a team, and deactivating them takes it away', async () => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  const org = team.split('/')[0]!;
  // An identity provider that answers its discovery: the directory works within the organization's single sign-on.
  let issuer = '';
  const idp = createServer((req, res) => {
    res.writeHead(req.url === '/.well-known/openid-configuration' ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` }));
  });
  await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
  try {
    await page.goto(`/admin/o/${org}?tab=security`);
    const directory = page.locator('.set-row').filter({ hasText: 'Directory (SCIM)' });
    await expect(directory.getByText(/Set up single sign-on first/)).toBeVisible();
    // Nothing to do there until single sign-on is set up: no token to make yet.
    await expect(directory.getByRole('button', { name: 'Create token' })).toHaveCount(0);
    // Single sign-on names only domains the organization has shown are its own: the installation admin accepts this one.
    await page.getByLabel('Domain', { exact: true }).fill('example.org');
    await page.getByRole('button', { name: 'Add domain' }).click();
    await page.getByRole('button', { name: 'Accept without DNS' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Accept without DNS' }).click();
    await expect(page.getByText(/Accepted by an installation admin/)).toBeVisible();
    await page.getByRole('button', { name: 'Set up', exact: true }).click();
    await page.getByLabel('Name on the button').fill('Company login');
    await page.getByLabel('Issuer').fill(issuer);
    await page.getByLabel('Client ID', { exact: true }).fill('platform');
    await page.getByLabel('Client secret', { exact: true }).fill('e2e-client-secret');
    await page.getByRole('textbox', { name: 'Email domains', exact: true }).fill('example.org');
    await page.getByRole('button', { name: 'Add a rule' }).click();
    await page.getByLabel('Group of rule 1').fill('Analysts');
    await page.getByLabel('Team of rule 1').selectOption({ label: 'Sales' });
    await page.getByLabel('Role of rule 1').selectOption('editor');
    await page.getByRole('form', { name: 'Single sign-on' }).getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Company login', { exact: true })).toBeVisible();

    await directory.getByRole('button', { name: 'Create token' }).click();
    const token = await directory.getByLabel('The directory’s token').inputValue();
    expect(token).toMatch(/^scim_/);
    await expect(directory).toContainText('/scim/v2');
    await expect(directory).toContainText('Copy it now: it is not shown again.');

    // The directory, as Microsoft Entra ID calls it.
    const scim = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${BASE_URL}/scim/v2${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, json: (res.status === 204 ? null : await res.json()) as { id: string; active: boolean } };
    };
    const person = await scim('POST', '/Users', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'nora@example.org',
      name: { givenName: 'Nora', familyName: 'Vidal' },
      emails: [{ value: 'nora@example.org', type: 'work', primary: true }],
      active: true,
    });
    expect(person.status).toBe(201);
    expect((await scim('POST', '/Groups', { displayName: 'Analysts', members: [{ value: person.json.id }] })).status).toBe(201);
    const nora = async () =>
      ((await (await page.request.get(`/api/admin/teams/${team}`)).json()) as { members: { email: string; role: string; sso: boolean }[] }).members.filter((m) => m.email === 'nora@example.org');
    expect(await nora()).toMatchObject([{ role: 'editor', sso: true }]);
    await page.reload();
    await expect(directory).toContainText('1 active person · 0 deactivated · 1 group');

    // Deactivated in the directory: out of the team at once, and in the activity log.
    const off = await scim('PATCH', `/Users/${person.json.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
    expect(off.json.active).toBe(false);
    expect(await nora()).toEqual([]);
    await page.reload();
    await expect(directory).toContainText('0 active people · 1 deactivated · 1 group');
    // The organization's activity is a section of its own.
    await page.goto(`/admin/o/${org}?tab=activity`);
    await expect(page.getByText('Person deactivated by the directory')).toBeVisible();
    await page.goto(`/admin/o/${org}?tab=security`);
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(result.violations.map((v) => `${v.id} at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  } finally {
    // The sign-in page of the tests that follow offers no provider.
    await page.request.delete(`/api/admin/orgs/${org}/sso`, { headers: { origin: new URL(BASE_URL).origin } });
    idp.close();
  }
});

test('an organization admin sets up SAML with the provider’s metadata, and a person signs in at the provider and lands in the team its group gives', async ({ browser }) => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  const org = team.split('/')[0]!;
  // A SAML provider: its sign-in page names the person, and its button posts the signed answer back, as Keycloak's or Entra's do.
  let saml: SamlIdp | null = null;
  const asked: { id: string; issuer: string }[] = [];
  const pages: string[] = [];
  const idp = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    // The first answer's page again: what someone who copied it would post.
    if (url.pathname === '/again' && pages[0]) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(pages[0]);
      return;
    }
    if (!saml || url.pathname !== new URL(saml.ssoUrl).pathname) {
      res.writeHead(404).end();
      return;
    }
    const request = SamlIdp.request(url.href);
    asked.push({ id: request.id, issuer: request.issuer });
    const answer = saml.answer({
      inResponseTo: request.id,
      audience: request.issuer,
      acs: request.acs,
      nameId: 'sam@example.org',
      attributes: { givenName: 'Sam', sn: 'Ortiz', groups: ['Analysts', 'Everyone'] },
      sign: 'both',
    });
    const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const html = `<!doctype html><html lang="en"><title>Test provider</title><main><h1>Test provider</h1>
<form method="post" action="${attr(request.acs)}"><input type="hidden" name="SAMLResponse" value="${attr(answer)}"><input type="hidden" name="RelayState" value="${attr(request.relayState)}"><button>Sign in as Sam Ortiz</button></form></main></html>`;
    pages.push(html);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve));
  const idpBase = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
  saml = new SamlIdp(idpBase);
  const signInPath = new URL(saml.ssoUrl).pathname;
  const signedOut = await newContext(browser);
  const another = await newContext(browser);
  try {
    await page.goto(`/admin/o/${org}?tab=security`);
    await page.getByRole('button', { name: 'Set up', exact: true }).click();
    await page.getByRole('radio', { name: /SAML 2\.0/ }).check();
    await page.getByRole('radio', { name: 'Paste its metadata' }).check();
    await page.getByLabel('Metadata (XML)').fill(saml.metadata());
    await page.getByLabel('Name on the button').fill('Company SAML');
    await page.getByRole('textbox', { name: 'Email domains', exact: true }).fill('example.org');
    await page.getByRole('button', { name: 'Add a rule' }).click();
    await page.getByLabel('Group of rule 1').fill('Analysts');
    await page.getByLabel('Team of rule 1').selectOption({ label: 'Sales' });
    await page.getByLabel('Role of rule 1').selectOption('viewer');
    await page.getByRole('form', { name: 'Single sign-on' }).getByRole('button', { name: 'Save' }).click();

    // Saved: what the metadata said, and what to give the provider.
    const panel = page.locator('.set-row').filter({ hasText: 'Identity provider' });
    await expect(panel.getByText('Company SAML', { exact: true })).toBeVisible();
    await expect(panel).toContainText(saml.entityId);
    await expect(panel).toContainText(saml.ssoUrl);
    await expect(panel).toContainText('For your provider');
    const acs = (await panel.locator('.sso-sp-row', { hasText: 'Reply URL (ACS)' }).locator('code').textContent()) ?? '';
    expect(acs).toBe(`${BASE_URL}/api/auth/sso/saml/acs`);
    const entityId = (await panel.locator('.sso-sp-row', { hasText: 'Entity ID (Identifier)' }).locator('code').textContent()) ?? '';
    const metadataUrl = (await panel.locator('.sso-sp-row').filter({ has: page.locator('dt', { hasText: /^Metadata$/ }) }).locator('code').textContent()) ?? '';
    const metadata = await fetch(metadataUrl);
    expect(metadata.headers.get('content-type')).toContain('application/samlmetadata+xml');
    expect(await metadata.text()).toContain(acs);
    await settled(page);
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(result.violations.map((v) => `${v.id} at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);

    // Someone who never had an account signs in with the button, at the provider.
    const person = await signedOut.newPage();
    await person.goto('/login');
    await person.getByRole('button', { name: 'Sign in with Company SAML' }).click();
    await expect(person.getByRole('heading', { name: 'Test provider' })).toBeVisible();
    await person.getByRole('button', { name: 'Sign in as Sam Ortiz' }).click();
    await person.waitForURL((u) => u.origin === new URL(BASE_URL).origin && !u.pathname.startsWith('/login') && !u.pathname.startsWith('/api/'));
    const me = (await (await person.request.get('/api/me')).json()) as { user: { email: string; name: string }; active_team: string };
    expect(me).toMatchObject({ user: { email: 'sam@example.org', name: 'Sam Ortiz' }, active_team: team });
    // The request named the platform as the admin was told to set it up at the provider.
    expect(entityId).toMatch(/^http/);
    expect(asked.map((a) => a.issuer)).toEqual([entityId]);
    const members = ((await (await page.request.get(`/api/admin/teams/${team}`)).json()) as { members: { email: string; role: string; sso: boolean }[] }).members;
    expect(members.filter((m) => m.email === 'sam@example.org')).toMatchObject([{ role: 'viewer', sso: true }]);

    // The same answer, posted again from another browser, signs no one in: it starts a sign-in of its own at the provider.
    const copied = await another.newPage();
    await copied.goto(`${idpBase}/again`);
    await copied.getByRole('button', { name: 'Sign in as Sam Ortiz' }).click();
    await copied.waitForURL((u) => u.origin === idpBase && u.pathname === signInPath);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.id).not.toBe(asked[0]!.id);
    expect((await copied.request.get(`${BASE_URL}/api/me`)).status()).toBe(401);
  } finally {
    await page.request.delete(`/api/admin/orgs/${org}/sso`, { headers: { origin: new URL(BASE_URL).origin } });
    await signedOut.close();
    await another.close();
    idp.close();
  }
});

test('a team lead adds a database agent, starts it in the database’s network, and a connection reaches its database through it', async () => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  // A ClickHouse the agent reaches: it answers with its databases and a row.
  const db = createServer((req, res) => {
    let sql = '';
    req.on('data', (chunk: Buffer) => (sql += chunk.toString()));
    req.on('end', () => {
      const rows = sql.includes('system.databases') ? [['name'], ['String'], ['sales_es']] : [['n'], ['UInt64'], [1]];
      res.end(`${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
    });
  });
  await new Promise<void>((resolve) => db.listen(0, '127.0.0.1', resolve));
  const port = (db.address() as AddressInfo).port;
  const stop = new AbortController();
  let running: Promise<void> | undefined;
  try {
    // Database agents are a section of their own in the team's settings.
    await page.goto(`/admin/t/${team}?tab=agents`);
    // The section is named by how many there are: «0 agents», then «1 agent».
    const agents = page.getByRole('region', { name: /^\d+ agents?$/ });
    await agents.getByRole('button', { name: 'Add an agent' }).click();
    await agents.getByLabel('Name of the agent').fill('office');
    await agents.getByRole('button', { name: 'Create and show its token' }).click();
    const token = await agents.getByLabel('Token of office').inputValue();
    expect(token).toMatch(/^agt_/);
    await expect(agents.locator('.agent-command')).toContainText(`AGENT_TOKEN=${token}`);
    await expect(agents.getByText('Not connected', { exact: true })).toBeVisible();

    // The agent, as `node dist/cli.js agent` runs it, allowed to reach that database only.
    running = runAgent({ url: BASE_URL, token, allow: parseAllow(`127.0.0.1:${port}`), signal: stop.signal, log: () => undefined });
    await expect(async () => {
      await page.reload();
      await expect(agents.getByText('Connected', { exact: true })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(agents).toContainText(`Allows: 127.0.0.1:${port}`);

    await page.goto(`/admin/t/${team}?tab=connections`);
    await page.getByRole('button', { name: 'New connection' }).click();
    const form = page.locator('form.panel');
    await form.getByLabel('Name').fill('remote');
    await form.getByLabel(/^Address/).fill(`http://127.0.0.1:${port}`);
    await form.getByLabel('Database user').fill('reader');
    await form.getByLabel('Password').fill('reader-password');
    await form.getByLabel('Reached').selectOption('office');
    await form.getByRole('button', { name: 'Check credential' }).click();
    await form.getByLabel('sales_es').check();
    await form.getByRole('button', { name: 'Save connection' }).click();
    const card = page.locator('.panel').filter({ has: page.getByRole('heading', { name: /^remote/ }) });
    await expect(card).toContainText('through the agent office');
    await card.getByRole('button', { name: 'Test' }).click();
    await expect(card.getByText('It works and reaches every chosen database.')).toBeVisible();
    await page.goto(`/admin/t/${team}?tab=agents`);
    await expect(agents).toContainText('Used by: remote');
  } finally {
    stop.abort();
    await running?.catch(() => undefined);
    db.close();
  }
});

test('the main pages pass an accessibility check (WCAG 2.1 AA) in both themes, the dashboard with its frame', async () => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  const problems: string[] = [];
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const path of ['/', '/?scope=templates', `/d/${DASHBOARD}`, '/new', '/analysis', `/admin/t/${team}`, `/admin/t/${team}?tab=connections`, `/admin/t/${team}?tab=apps`, '/security']) {
      await page.goto(path);
      if (path.startsWith('/d/')) await expectSampleDrawn(page);
      else await expect(page.locator('h1').first()).toBeVisible();
      const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      for (const v of result.violations) problems.push(`${theme} ${path}: ${v.id} (${v.impact}) at ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`);
    }
  }
  await page.emulateMedia({ colorScheme: null });
  expect(problems).toEqual([]);
});

test('a dashboard whose data is in the cache draws in under two seconds', async () => {
  await page.goto(`/d/${DASHBOARD}`);
  await expectSampleDrawn(page);
  const started = Date.now();
  await page.reload();
  await expectSampleDrawn(page);
  expect(Date.now() - started).toBeLessThan(2_000);
});

test('Security and a broken link open tabs of their own; the library’s tab stays the library', async () => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Dashboards', level: 1 })).toBeVisible();
  await page.locator('button.person').click();
  await page.getByRole('menuitem', { name: 'Security' }).click();
  await expect(page.getByRole('heading', { name: 'Security', level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/^Security · /);
  // The library's tab still opens the library.
  await page.locator('.wtab', { hasText: 'Dashboards' }).first().locator('.wtab-main').click();
  await expect(page.getByRole('heading', { name: 'Dashboards', level: 1 })).toBeVisible();
  // A mistyped address says so.
  await page.goto('/nope/whatever');
  await expect(page.getByRole('heading', { name: 'This page does not exist', level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/^This page does not exist · /);
  await page.getByRole('link', { name: 'Go to the dashboards' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboards', level: 1 })).toBeVisible();
});

test('no page makes the whole document scroll under the frame (text hidden for screen readers stays inside the page)', async () => {
  const team = ((await (await page.request.get('/api/me')).json()) as { active_team: string }).active_team;
  const org = team.split('/')[0]!;
  for (const path of [`/admin/o/${org}`, `/admin/o/${org}?tab=assistant`, `/admin/o/${org}?tab=privacy`, `/admin/t/${team}`, `/admin/t/${team}?tab=general`, '/']) {
    await page.goto(path);
    await expect(page.locator('#main h1').first()).toBeVisible();
    const sizes = (await page.evaluate('[document.scrollingElement.scrollHeight, window.innerHeight]')) as [number, number];
    expect(sizes[0], path).toBeLessThanOrEqual(sizes[1]);
  }
});

test('on a tablet, a menu opened from the top bar opens above the panel that covers the page', async () => {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 820, height: 1000 });
  try {
    await page.goto(`/d/${DASHBOARD}`);
    await expectSampleDrawn(page);
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(page.locator('.inspector-scrim')).toBeVisible();
    await page.locator('.tab-switch').click();
    const panel = page.locator('.pop-panel').first();
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    const hit = (await page.evaluate(`document.elementFromPoint(${box.x + box.width / 2}, ${box.y + box.height / 2})?.closest('.pop-panel') !== null`)) as boolean;
    expect(hit).toBe(true);
    await page.keyboard.press('Escape');
  } finally {
    await page.setViewportSize(size);
  }
});

test('the dashboard header follows the room it has: the menu folds on a dashboard and again beside a docked panel, and a narrow header moves Comments and Share into More', async () => {
  const size = page.viewportSize()!;
  try {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');
    await expect(page.locator('.shell')).toHaveAttribute('data-menu', 'shown');
    // A dashboard is a canvas: opening it folds the menu; the button in the bar shows it, with the focus on the one
    // that hides it again.
    await page.goto(`/d/${DASHBOARD}`);
    await expectSampleDrawn(page);
    await expect(page.locator('.shell')).toHaveAttribute('data-menu', 'hidden');
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect(page.locator('.shell')).toHaveAttribute('data-menu', 'shown');
    await expect(page.getByRole('button', { name: 'Hide the menu' })).toBeFocused();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    // Beside the menu and the panel the dashboard would have a phone's width: the menu folds again.
    await expect(page.locator('.shell')).toHaveAttribute('data-menu', 'hidden');
    // The menu's column closes with a short transition.
    await expect.poll(async () => (await page.locator('iframe.dash-frame').boundingBox())!.width).toBeGreaterThan(500);
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(page.locator('.shell')).toHaveAttribute('data-menu', 'hidden');
    // The other pages keep the menu as the person left it. The app's mark, in the bar while the menu is folded, leads there.
    await page.locator('.topbar-brand').click();
    await expect(page.locator('.shell')).toHaveAttribute('data-menu', 'shown');
    await page.goto(`/d/${DASHBOARD}`);
    await expectSampleDrawn(page);

    await page.setViewportSize({ width: 400, height: 800 });
    await expect(page.locator('.dash-top .crumbs')).toBeHidden();
    await expect(page.locator('.dash-top').getByRole('button', { name: 'Share' })).toBeHidden();
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Share' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Share' })).toBeVisible();
    await page.getByRole('button', { name: 'Close the panel' }).click();
  } finally {
    await page.setViewportSize(size);
  }
});

test('a phone on its side gets the phone layout: the menu opens over the page, and nothing is cut at 320 px', async () => {
  const size = page.viewportSize()!;
  try {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto(`/d/${DASHBOARD}`);
    await expectSampleDrawn(page);
    await expect(page.locator('#app-menu')).toBeHidden();
    await page.setViewportSize({ width: 320, height: 640 });
    for (const path of ['/', `/d/${DASHBOARD}`, '/analysis']) {
      await page.goto(path);
      await expect(page.locator('#main h1, #main .dash-top').first()).toBeAttached();
      await page.waitForTimeout(300);
      const sizes = (await page.evaluate("[document.querySelector('#main').scrollWidth, document.querySelector('#main').clientWidth]")) as [number, number];
      expect(sizes[0], path).toBeLessThanOrEqual(sizes[1]);
    }
  } finally {
    await page.setViewportSize(size);
  }
});

test('shortcuts work with the focus inside the dashboard, the phone menu takes the focus, and the team switcher leads to the team’s settings', async () => {
  await page.goto(`/d/${DASHBOARD}`);
  await expectSampleDrawn(page);
  // A click inside the frame moves the focus there; Ctrl+K still opens the search.
  await frameOf(page).locator('.pt-table th button').first().click();
  await page.keyboard.press('Control+k');
  await expect(page.locator('.palette')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.palette')).toBeHidden();

  const size = page.viewportSize()!;
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect.poll(() => page.evaluate("document.activeElement?.closest('#app-menu') !== null")).toBe(true);
    await page.keyboard.press('Escape');
  } finally {
    await page.setViewportSize(size);
  }

  // On a dashboard the menu is folded: the button in the bar shows it.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.locator('.team-switch').click();
  await page.getByRole('menuitem', { name: 'Team settings' }).click();
  await expect(page).toHaveURL(/\/admin\/t\//);
  // Named after the team and the section on screen (the settings tab keeps the section it was left on).
  await expect(page).toHaveTitle(/^Sales · \w+ · /);
});

test('Data shows where the team’s numbers come from: datasets, connections and files, in one place', async () => {
  await page.goto('/');
  await page.locator('#app-menu').getByRole('link', { name: 'Data', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Data', level: 1 })).toBeVisible();
  await expect(page.locator('.list-table code', { hasText: 'sample_sales_totals' })).toBeVisible();
  await page.getByRole('link', { name: 'Connections' }).click();
  await expect(page.locator('.list-table strong').first()).toBeVisible();
  await page.getByRole('link', { name: 'Files' }).click();
  await expect(page.getByText('sample_orders').first()).toBeVisible();
  // A lead manages them in the team's settings.
  await page.getByRole('link', { name: 'Datasets' }).click();
  await page.getByRole('link', { name: 'Manage in settings' }).click();
  await expect(page).toHaveURL(/\/admin\/t\/.*tab=datasets/);
});

test('a dataset is written by hand: a mistake shows its error, the fixed query its rows, and a change is saved as a new version', async () => {
  await page.goto('/data');
  await page.getByRole('link', { name: 'New dataset' }).click();
  await expect(page).toHaveURL(/\/data\/dataset$/);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('orders_by_channel');
  const sql = page.getByRole('textbox', { name: 'Query' });
  await sql.fill('SELECT channel, count(*) AS orders FROM sample_order GROUP BY channel');
  await page.getByRole('button', { name: 'Run' }).click();
  const preview = page.getByRole('region', { name: 'First rows' });
  // The error as it came, and a way to hand it to the assistant.
  await expect(preview.getByRole('alert')).toContainText('sample_order');
  await expect(preview.getByRole('link', { name: 'Ask the assistant to fix it' })).toHaveAttribute('href', /^\/assistant\?q=/);
  await sql.fill('SELECT channel, count(*) AS orders FROM sample_orders GROUP BY channel');
  // Ctrl+Enter runs it too.
  await sql.press('Control+Enter');
  await expect(preview.locator('tbody tr').first()).toBeVisible();
  await expect(preview.locator('th', { hasText: 'orders' })).toBeVisible();

  await page.getByRole('button', { name: 'Create dataset' }).click();
  await expect(page).toHaveURL(/\/data\/dataset\/orders_by_channel\?created/);
  await expect(page.getByText('Dataset orders_by_channel created.')).toBeVisible();
  await expect(page.getByText('Version 1', { exact: false })).toBeVisible();

  await sql.fill('SELECT channel, count(*) AS orders FROM sample_orders GROUP BY channel ORDER BY orders DESC');
  await expect(page.getByRole('region', { name: 'Changes to the query' })).toContainText('ORDER BY orders DESC');
  await page.getByRole('button', { name: 'Save as a new version' }).click();
  await expect(page.getByText('Saved as version 2.')).toBeVisible();
  // It is in the team's list, for the assistant and the dashboards too.
  await page.getByRole('link', { name: 'Datasets' }).click();
  await expect(page.locator('.list-table code', { hasText: 'orders_by_channel' })).toBeVisible();
});

test('over the page on a tablet, a side panel keeps the focus, closes with Escape and gives the focus back', async () => {
  const size = page.viewportSize()!;
  try {
    await page.setViewportSize({ width: 820, height: 1000 });
    await page.goto(`/d/${DASHBOARD}`);
    await expectSampleDrawn(page);
    // The filter's chips are a group named by the filter.
    await expect(page.getByRole('group', { name: 'Channel' })).toBeVisible();
    // (At this width Comments and Share are in More; the assistant's button stays in the header.)
    const opener = page.getByRole('button', { name: 'Assistant', exact: true });
    await opener.click();
    const panel = page.getByRole('dialog', { name: 'Side panel' });
    await expect(panel).toBeVisible();
    await expect.poll(() => page.evaluate("document.activeElement?.closest('aside.inspector') !== null")).toBe(true);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(opener).toBeFocused();
  } finally {
    await page.setViewportSize(size);
  }
});

test('the ask bar tucks into a corner button while the dashboard scrolls down, and comes back on the way up', async () => {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 600 });
  try {
    await page.goto(`/d/${DASHBOARD}`);
    await expectSampleDrawn(page);
    const dock = page.locator('.ask-dock');
    await expect(dock).not.toHaveClass(/is-tucked/);
    await page.locator('.content').evaluate((el) => el.scrollBy(0, 300));
    await expect(dock).toHaveClass(/is-tucked/);
    // Still the same button, with the same name.
    const ask = page.getByRole('button', { name: 'Ask about this dashboard', exact: true });
    await expect(ask).toBeVisible();
    await page.locator('.content').evaluate((el) => el.scrollBy(0, -200));
    await expect(dock).not.toHaveClass(/is-tucked/);
    // From the keyboard, a link before the dashboard gets past it to the ask bar.
    await page.getByRole('button', { name: 'Skip to “Ask about this dashboard”' }).focus();
    await page.keyboard.press('Enter');
    await expect(ask).toBeFocused();
  } finally {
    await page.setViewportSize(size);
  }
});

test('two-step sign-in is turned on in Security, and the next sign-in asks for a code from the app', async () => {
  await page.goto('/security');
  await page.getByRole('button', { name: 'Turn on' }).click();
  // What an authenticator app would compute from the key the page shows.
  const key = ((await page.locator('.tf-secret').textContent()) ?? '').replace(/\s+/g, '');
  const appCode = (ahead = 0) => codeAt(fromBase32(key), stepOf(Date.now()) + ahead);
  await page.getByRole('textbox', { name: 'Code from your app' }).fill(appCode());
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText(/Keep these recovery codes somewhere safe/)).toBeVisible();
  expect(await page.locator('.tf-codes code').allTextContents()).toHaveLength(10);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByText('Two-step sign-in is on. Your other sessions were closed.')).toBeVisible();

  await page.locator('button.person').click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  // The code that turned it on does not work twice: the next one does.
  await page.getByRole('textbox', { name: 'Code from your app, or a recovery code' }).fill(appCode(1));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('button.person')).toBeVisible();
});

test('a reader’s own: a star keeps the dashboard in Favourites, a view opens it with its filters, and it is sent to them by email', async () => {
  await page.goto(`/d/${DASHBOARD}`);
  await expect(page.getByRole('heading', { name: 'Sample shop sales', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Add Sample shop sales to favourites' }).click();
  await expect(page.getByRole('button', { name: 'Remove Sample shop sales from favourites' })).toHaveAttribute('aria-pressed', 'true');

  // The filters on screen, saved as the view the dashboard opens with.
  await page.getByLabel('Period').selectOption('last_7_days');
  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('textbox', { name: 'Save these filters as' }).fill('Last week');
  await page.getByRole('checkbox', { name: 'Open the dashboard with it' }).check();
  await page.getByRole('button', { name: 'Save view' }).click();
  await expect(page.locator('.views-apply', { hasText: 'Last week' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByLabel('Period').selectOption('last_30_days');
  await page.goto(`/d/${DASHBOARD}`);
  await expect(page.getByLabel('Period')).toHaveValue('last_7_days');

  // Sent to them, from the download menu.
  await page.getByRole('button', { name: 'Download data' }).click();
  await page.getByRole('menuitem', { name: 'Send it to me by email…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send it to me' });
  await dialog.getByRole('combobox', { name: 'Filters' }).selectOption({ label: 'Last week' });
  await dialog.getByRole('button', { name: 'Send it to me' }).click();
  await expect(dialog.getByText('You will get it by email.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  // Favourites follow the account; the delivery is listed in Security, to stop it there.
  await page.goto('/');
  await page.getByRole('tab', { name: /Favourites/ }).click();
  await expect(page.locator('.lib-row .lib-name', { hasText: 'Sample shop sales' })).toBeVisible();
  await page.goto('/security');
  const mine = page.getByRole('region', { name: 'Dashboards sent to me' });
  await expect(mine.getByRole('link', { name: 'Sample shop sales' })).toBeVisible();
  await mine.getByRole('button', { name: 'Stop getting Sample shop sales' }).click();
  await expect(mine).toBeHidden();
});

test('a dashboard is presented on a wall screen: only the page, its title and the time, the presentation kept in its address', async () => {
  await page.goto(`/d/${DASHBOARD}`);
  await page.getByRole('button', { name: 'More actions' }).click();
  const opened = context.waitForEvent('page');
  await page.getByRole('menuitem', { name: 'Present on a screen…' }).click();
  await page.getByRole('dialog', { name: 'Present on a screen' }).getByRole('button', { name: 'Open the presentation' }).click();
  const screen = await opened;
  await expect(screen).toHaveURL(/present=1&refresh=5/);
  const bar = screen.getByRole('banner').filter({ hasText: 'Sample shop sales' });
  await expect(bar).toBeVisible();
  await expect(screen.locator('.sidebar')).toBeHidden();
  await expect(screen.locator('.dash-filters')).toBeHidden();
  await expectSampleDrawn(screen);
  // The page writes its filters to the address and keeps the presentation there.
  await expect(screen).toHaveURL(/present=1/);
  await screen.close();
});

test('signing out ends the session and shows the sign-in page', async () => {
  await page.locator('button.person').click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page).toHaveURL(new URL('/', BASE_URL).href);
  expect((await page.request.get('/api/me')).status()).toBe(401);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});
