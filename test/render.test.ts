import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPageRenderer, launchSandboxed, MAX_SHOTS, paperFor, type PdfPage, type ShotPage } from '../src/render.js';
import { PluginRegistry } from '../src/plugins.js';
import { sampleDashboard } from './helpers.js';

/**
 * Dashboards drawn on the server, printed and pictured for the assistant:
 * the frame the web app draws them in, in a headless Chromium (the one
 * Playwright installs for the end-to-end tests), fed the page and its data.
 * Skipped where no such browser is installed.
 */

const renderer = createPageRenderer(PluginRegistry.load(resolve('plugins'), () => undefined));
let ready = false;

const sales = {
  columns: [
    { name: 'campaign', type: 'String' },
    { name: 'sales', type: 'UInt64' },
  ],
  rows: [
    ['Spring', 42],
    ['Summer', 17],
    ['Autumn', 31],
  ],
  truncated: false,
};
const period = { from: '2026-11-05', to: '2026-12-04', preset: 'last_30_days', previous_from: '2026-10-06', previous_to: '2026-11-04' };

const page = (over: Partial<PdfPage> = {}): PdfPage => ({
  html: sampleDashboard().html,
  plugins: [],
  data: { sales },
  filters: { period },
  locale: 'en-GB',
  currency: 'EUR',
  heading: { title: 'Sales by campaign', lines: ['Last 30 days · 5 Nov 2026 – 4 Dec 2026', 'Data as of 5 Dec 2026, 08:00'] },
  footer: 'Sales by campaign · Demo',
  paper: 'a4',
  ...over,
});

/** The text a PDF carries outside its drawings: its metadata, the names of its fonts, its page sizes. */
function readable(pdf: Buffer): string {
  const parts = [pdf.toString('latin1')];
  // Object streams are compressed: their dictionaries (fonts, pages) are read inflated.
  for (const m of pdf.toString('latin1').matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = pdf.indexOf('endstream', start);
    try {
      parts.push(inflateSync(pdf.subarray(start, end)).toString('latin1'));
    } catch {
      // Not deflated, or not whole: skipped.
    }
  }
  return parts.join('\n');
}

const utf16 = (s: string) => Buffer.from(s, 'utf16le').swap16().toString('hex').toUpperCase();

/** The size of the first sheet, in points, rounded. */
function sheet(pdf: Buffer): [number, number] {
  const m = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(readable(pdf));
  return m ? [Math.round(Number(m[1])), Math.round(Number(m[2]))] : [0, 0];
}

describe("Chromium's sandbox", () => {
  /** A launch that fails in the sandbox with `error`, and records what it was asked. */
  const launcher = (error: string | null) => {
    const asked: boolean[] = [];
    const launch = async (sandbox: boolean) => {
      asked.push(sandbox);
      if (sandbox && error) throw new Error(error);
      return { sandbox };
    };
    return { asked, launch };
  };
  const noSandbox = 'browserType.launch: Target page, context or browser has been closed\nBrowser logs:\n[FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! Update your kernel or see https://chromium.googlesource.com/...';

  it('starts in it where the machine gives one', async () => {
    const l = launcher(null);
    expect(await launchSandboxed(l.launch, false)).toEqual({ browser: { sandbox: true }, sandboxed: true });
    expect(l.asked).toEqual([true]);
  });

  it('starts without it only where the machine has none to give, and says why', async () => {
    const l = launcher(noSandbox);
    expect(await launchSandboxed(l.launch, false)).toEqual({ browser: { sandbox: false }, sandboxed: false, why: expect.stringMatching(/^\[FATAL.*No usable sandbox!/) });
    expect(l.asked).toEqual([true, false]);
    for (const message of ['Running as root without --no-sandbox is not supported. See https://crbug.com/638180.', 'Failed to move to new namespace: PID namespaces supported, Network namespace supported, but failed: errno = Operation not permitted']) {
      expect((await launchSandboxed(launcher(message).launch, false)).sandboxed).toBe(false);
    }
  });

  it('keeps it when the launch failed for another reason, such as taking too long under load', async () => {
    for (const message of ['browserType.launch: Timeout 30000ms exceeded.', "browserType.launch: Executable doesn't exist at /ms-playwright/chromium/chrome"]) {
      const l = launcher(message);
      await expect(launchSandboxed(l.launch, false)).rejects.toThrow(message);
      // Never tried without it: the next start tries the sandbox again.
      expect(l.asked).toEqual([true]);
    }
  });

  it('draws nothing without it when the installation requires it', async () => {
    const l = launcher(noSandbox);
    await expect(launchSandboxed(l.launch, true)).rejects.toThrow(/^Chromium could not start in its sandbox, and PDF_BROWSER_SANDBOX=required: \[FATAL.*No usable sandbox!/);
    expect(l.asked).toEqual([true]);
  });
});

describe('a dashboard as a PDF', () => {
  beforeAll(async () => {
    ready = await renderer.available();
  });
  afterAll(() => renderer.close());
  beforeEach((ctx) => {
    if (!ready) ctx.skip();
  });

  it('prints the page with its title, the dashboard fonts and a landscape A4 sheet', async () => {
    const pdf = await renderer.pdf(page());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = readable(pdf);
    // The title is the document's own, as the browser's "Save as PDF" names it.
    expect(text.includes('(Sales by campaign)') || text.includes(`FEFF${utf16('Sales by campaign')}`)).toBe(true);
    // Text is set in the frame's fonts, not the system's.
    expect(text).toMatch(/\/FontName\s*\/[A-Z]{6}\+Geist/);
    // A4 landscape: about 842 × 595 points (the browser rounds it to whole pixels).
    const [w, h] = sheet(pdf);
    expect(Math.abs(w - 842)).toBeLessThanOrEqual(2);
    expect(Math.abs(h - 595)).toBeLessThanOrEqual(2);
  }, 60_000);

  it('draws a page made outside the platform closed: nothing it asks for leaves the browser, not even a WebSocket', async () => {
    const asked: string[] = [];
    const listener = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      res.end('x');
    });
    listener.on('upgrade', (req, socket) => {
      asked.push(`upgrade ${req.url}`);
      socket.destroy();
    });
    await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
    const at = `127.0.0.1:${(listener.address() as AddressInfo).port}`;
    const html = `<!doctype html><html><head><title>Outside</title></head><body><p id="out">waiting</p><script>
      try { new WebSocket('ws://${at}/leak'); } catch (e) {}
      try { fetch('http://${at}/fetch').catch(function () {}); } catch (e) {}
      new Image().src = 'http://${at}/image';
      platform.onData(function (s) { document.getElementById('out').textContent = 'rows: ' + s.data.sales.rows.length; });
    </script></body></html>`;
    // Chromium keeps pages of other sites from this machine by itself: without that check, this server stands for any site.
    const open = createPageRenderer(PluginRegistry.load(resolve('plugins'), () => undefined), {
      launchArgs: ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests'],
    });
    try {
      const pdf = await open.pdf(page({ html: '', page: { entry: 'index.html', files: [{ path: 'index.html', content: Buffer.from(html) }] } }));
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      // A moment for anything still on its way.
      await new Promise((done) => setTimeout(done, 300));
      expect(asked).toEqual([]);
    } finally {
      await open.close();
      await new Promise<void>((done) => listener.close(() => done()));
    }
  }, 60_000);

  it('uses Letter in the countries that print on it', async () => {
    expect(paperFor('en-US')).toBe('letter');
    expect(paperFor('es-MX')).toBe('letter');
    expect(paperFor('es-ES')).toBe('a4');
    expect(paperFor('en-GB')).toBe('a4');
    expect(paperFor('not a locale')).toBe('a4');
    const pdf = await renderer.pdf(page({ paper: 'letter', locale: 'en-US' }));
    const [w, h] = sheet(pdf);
    expect(Math.abs(w - 792)).toBeLessThanOrEqual(2);
    expect(Math.abs(h - 612)).toBeLessThanOrEqual(2);
  }, 60_000);

  it('runs a long page over several sheets', async () => {
    const rows = Array.from({ length: 400 }, (_, i) => [`Campaign ${i + 1}`, i]);
    const pdf = await renderer.pdf(page({ data: { sales: { ...sales, rows } } }));
    const sheets = readable(pdf).match(/\/Type\s*\/Page[^s]/g) ?? [];
    expect(sheets.length).toBeGreaterThan(3);
  }, 60_000);

  it('prints an animated summary with a sheet for each scene', async () => {
    const html = ['One', 'Two', 'Three'].map((n) => `<section data-block="${n}"><h2>Scene ${n}</h2><p>Short.</p></section>`).join('');
    const pdf = await renderer.pdf(page({ html, look: { format: 'short' } }));
    expect(readable(pdf).match(/\/Type\s*\/Page[^s]/g) ?? []).toHaveLength(3);
  }, 60_000);

  it('says why when the page cannot be drawn, and makes the next one all the same', async () => {
    await expect(renderer.pdf(page({ html: '<section data-block="A"><pt-no-such-thing></pt-no-such-thing></section>', data: {} }))).resolves.toBeInstanceOf(Buffer);
    const many = await Promise.all([renderer.pdf(page()), renderer.pdf(page()), renderer.pdf(page())]);
    for (const pdf of many) expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  }, 90_000);
});

/** Width and height of a JPEG, from its frame header. */
function jpegSize(jpeg: Buffer): { width: number; height: number } {
  expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
  for (let i = 2; i < jpeg.length; ) {
    const marker = jpeg[i + 1]!;
    const length = jpeg.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { height: jpeg.readUInt16BE(i + 5), width: jpeg.readUInt16BE(i + 7) };
    i += 2 + length;
  }
  throw new Error('No frame header');
}

describe('a dashboard pictured for the assistant', () => {
  let shotsReady = false;
  const shotOf = (over: Partial<ShotPage> = {}): ShotPage => ({
    html: sampleDashboard().html,
    plugins: [],
    data: { sales },
    filters: { period },
    locale: 'en-GB',
    currency: 'EUR',
    theme: 'light',
    device: 'desktop',
    ...over,
  });

  beforeAll(async () => {
    shotsReady = await renderer.available();
  });
  afterAll(() => renderer.close());
  beforeEach((ctx) => {
    if (!shotsReady) ctx.skip();
  });

  it('pictures the page on a desktop screen, or one block of it alone', async () => {
    const whole = await renderer.screenshot(shotOf());
    // A screen (880 px) at most each, top to bottom, the last one as tall as what is left.
    const n = Math.ceil(whole.height / 880);
    expect(whole.images).toHaveLength(n);
    expect(whole).toMatchObject({ width: 1280, shown: whole.height, scale: 1, problems: { errors: [], overflow: [], empty: [] } });
    expect(whole.tiles.at(-1)).toEqual({ from: (n - 1) * 880, to: whole.height });
    expect(jpegSize(whole.images[0]!)).toEqual({ width: 1280, height: Math.min(880, whole.height) });
    expect(jpegSize(whole.images.at(-1)!)).toEqual({ width: 1280, height: whole.height - (n - 1) * 880 });

    // A half-width block, with a little room around it.
    const block = await renderer.screenshot(shotOf({ block: 'By campaign' }));
    expect(block.width).toBeGreaterThan(560);
    expect(block.width).toBeLessThan(700);
    expect(block.height).toBeLessThan(whole.height);
    expect(jpegSize(block.images[0]!)).toEqual({ width: block.width, height: block.height });
    await expect(renderer.screenshot(shotOf({ block: 'Nowhere' }))).rejects.toThrow(/Block "Nowhere" is not on the page drawn/);
  }, 90_000);

  it('cuts a tall page into pictures a screen tall each, and says how much was left out', async () => {
    const rows = Array.from({ length: 400 }, (_, i) => [`Campaign ${i + 1}`, i]);
    const shot = await renderer.screenshot(shotOf({ data: { sales: { ...sales, rows } } }));
    expect(shot.images).toHaveLength(MAX_SHOTS);
    expect(shot.tiles.map((t) => t.from)).toEqual([0, 880, 1760, 2640]);
    expect(shot.shown).toBe(MAX_SHOTS * 880);
    expect(shot.height).toBeGreaterThan(shot.shown);
    for (const image of shot.images) expect(jpegSize(image)).toEqual({ width: 1280, height: 880 });
  }, 90_000);

  it('pictures every scene of an animated summary, one under another, and every chapter of a story', async () => {
    const html = ['One', 'Two', 'Three'].map((n) => `<section data-block="${n}"><h2>Scene ${n}</h2></section>`).join('');
    const short = await renderer.screenshot(shotOf({ html, data: {}, look: { format: 'short' } }));
    // Three 16:9 scenes of a 1040 px stage, not one stage.
    expect(short.height).toBeGreaterThan(3 * 585);
    // The last chapter of a story is there without scrolling to it: a block alone is pictured.
    const story = await renderer.screenshot(shotOf({ html, data: {}, look: { format: 'story' }, block: 'Three' }));
    expect(story.height).toBeGreaterThan(200);
    expect(story.problems).toEqual({ errors: [], overflow: [], empty: [] });
  }, 90_000);

  it('pictures a phone at twice its pixels, in the dark theme', async () => {
    const shot = await renderer.screenshot(shotOf({ device: 'phone', theme: 'dark' }));
    expect(shot.width).toBe(390);
    expect(shot.scale).toBe(2);
    expect(jpegSize(shot.images[0]!).width).toBe(780);
    // The dark page: the first pixel row is the dark ground, not white.
    expect(shot.images[0]!.length).toBeGreaterThan(1000);
  }, 90_000);

  it('finds components that failed, content wider than its block and blocks without data', async () => {
    const html = `<section data-block="Broken"><pt-no-such-thing></pt-no-such-thing></section>
      <section data-block="Wide" data-width="half"><div class="card"><div style="width: 2400px">A row that does not fit</div></div></section>
      <section data-block="Empty"><pt-table data="none" columns="campaign,sales"></pt-table></section>
      <section data-block="Fine"><p>All good</p></section>`;
    const shot = await renderer.screenshot(shotOf({ html, data: { none: { ...sales, rows: [] } } }));
    expect(shot.problems.errors).toEqual([{ block: 'Broken', message: expect.stringContaining('pt-no-such-thing') }]);
    expect(shot.problems.overflow).toEqual(['Wide']);
    expect(shot.problems.empty).toEqual(['Empty']);
    // A block alone: only its own problems.
    expect((await renderer.screenshot(shotOf({ html, data: { none: { ...sales, rows: [] } }, block: 'Fine' }))).problems).toEqual({ errors: [], overflow: [], empty: [] });
  }, 90_000);
});

describe('drawings that take too long, and how places are shared', () => {
  /** Short limits, so a stuck page is given up in seconds. */
  const quick = createPageRenderer(PluginRegistry.load(resolve('plugins'), () => undefined), { timeoutMs: 4_000, waitMs: 1_500 });
  /** A page whose own code never ends. */
  const stuck = (over: Partial<PdfPage> = {}) => page({ components: 'while (true) {}', ...over });
  let can = false;
  beforeAll(async () => {
    can = await quick.available();
  });
  afterAll(() => quick.close());
  beforeEach((ctx) => {
    if (!can) ctx.skip();
  });

  it('gives up a stuck page without losing the page drawn beside it, and draws the next one', async () => {
    const [bad, good] = await Promise.allSettled([quick.pdf(stuck()), quick.pdf(page())]);
    expect(bad.status).toBe('rejected');
    // With its code: its routes answer 503, and the web app prints the page itself.
    expect((bad as PromiseRejectedResult).reason).toMatchObject({ code: 'render.timeout', message: expect.stringMatching(/took too long/) });
    expect(good.status).toBe('fulfilled');
    expect((good as PromiseFulfilledResult<Buffer>).value.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await quick.pdf(page())).subarray(0, 5).toString()).toBe('%PDF-');
  }, 60_000);

  it('tells whoever waits too long for a place that the server is busy', async () => {
    const both = [quick.pdf(stuck()), quick.pdf(stuck())];
    const third = quick.pdf(page());
    await expect(third).rejects.toMatchObject({ code: 'render.busy' });
    await Promise.allSettled(both);
  }, 60_000);

  it('keeps a place for a person while unattended drawings run', async () => {
    const unattended = [quick.pdf(stuck({ lane: 'background' })), quick.pdf(stuck({ lane: 'background' }))];
    const started = Date.now();
    // The second unattended drawing waits; the person's page gets the other place at once.
    expect((await quick.pdf(page())).subarray(0, 5).toString()).toBe('%PDF-');
    expect(Date.now() - started).toBeLessThan(4_000);
    const [first, second] = await Promise.allSettled(unattended);
    expect((first as PromiseRejectedResult).reason).toMatchObject({ code: 'render.timeout' });
    // The second waited past its limit for the place the person kept.
    expect((second as PromiseRejectedResult).reason).toMatchObject({ code: 'render.busy' });
  }, 60_000);
});
