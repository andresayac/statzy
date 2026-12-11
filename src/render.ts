import { createHash } from 'node:crypto';
import { log, errorText } from './log.js';
import { Hono } from 'hono';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { staticRoutes } from './http/static.js';
import { BRIDGE_FILE, PAGE_BRIDGE, pageCsp, pageFileType, withBridge } from './pages.js';
import type { PluginRegistry } from './plugins.js';
import { UserError } from './errors.js';
import { metrics } from './metrics.js';
import type { SourceData } from './shared/api/dashboards.js';

/** Every place is taken and the waiting line is full, or the wait ran out. */
function busy(): UserError {
  return new UserError('The server is busy drawing other pages. Try again in a moment.', 'invalid', 'render.busy');
}

/** A drawing given up: it took longer than it may. */
function tooLong(): UserError {
  return new UserError('The page took too long to draw. Try again in a moment.', 'invalid', 'render.timeout');
}

/**
 * The server could not draw now, but may in a moment: busy, or a drawing that
 * took too long. Its routes answer 503 (try again), and the web app prints
 * the page itself instead.
 */
export function renderStalled(err: unknown): err is UserError {
  return err instanceof UserError && (err.code === 'render.busy' || err.code === 'render.timeout');
}

/** Closes a page's context, unless it does not answer within `ms`: then false. */
async function closeWithin(context: BrowserContext | null, ms: number): Promise<boolean> {
  if (!context) return false;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([context.close().then(() => true as const, () => false as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dashboards drawn on the server by a headless Chromium: printed as PDF files
 * for scheduled deliveries, and pictured for the assistant, which looks at
 * a dashboard to see how it really looks. The browser opens the frame the
 * web app draws dashboards in and gets the page and its data, already read
 * as whoever asked.
 *
 * The browser reaches nothing. Every request it makes is answered here, in
 * this process, from the frame's own files (its script, the chart library,
 * plugins, fonts); anything else is refused. The frame's policy already
 * forbids the page any connection. The browser starts with the first page
 * and stops after a minute without one.
 */

/** A page to draw: what the frame gets from the web app. */
export interface DrawnPage {
  /** The page's HTML, as the frame draws it. */
  html: string;
  /** Plugins whose components the page may use. */
  plugins: string[];
  data: Record<string, SourceData>;
  filters: Record<string, unknown>;
  /** The tab drawn, when the page has tabs. */
  tab?: string | undefined;
  locale: string;
  currency: string;
  look?: unknown;
  /** Tokens of the design system it is drawn with; null or left out: the platform's look. */
  design?: unknown;
  /** The script of the team's own components the page uses (a bundle of their code); left out: none. */
  components?: string | null | undefined;
  /** The images its page shows (pt-image), as data: addresses by their id. */
  assets?: Record<string, string> | undefined;
  /**
   * A page made outside the platform, drawn instead of html: its files and the
   * one opened first. It is drawn closed, as on the web before a lead allows
   * it: its own files only.
   */
  page?: { entry: string; files: { path: string; content: Buffer }[] } | null | undefined;
  /**
   * Who waits for it: a person (the PDF button, the assistant), or nobody
   * (a scheduled delivery). Unattended drawings never take every place, so a
   * person always has one.
   */
  lane?: Lane | undefined;
}

export type Lane = 'interactive' | 'background';

export interface PdfPage extends DrawnPage {
  /** Written above the page: its title, and lines such as the period and when the data is from. */
  heading: { title: string; lines: string[] };
  /** Small print at the foot of every sheet, before the page number. */
  footer: string;
  paper: 'a4' | 'letter';
}

export const SHOT_DEVICES = ['desktop', 'phone'] as const;
export type ShotDevice = (typeof SHOT_DEVICES)[number];

export interface ShotPage extends DrawnPage {
  theme: 'light' | 'dark';
  device: ShotDevice;
  /** Only this block, by its data-block. */
  block?: string | undefined;
}

/** What the drawing found wrong, by block. */
export interface ShotProblems {
  /** Components that could not draw, with what they said. */
  errors: { block: string; message: string }[];
  /** Blocks with content wider than their box: it scrolls sideways or is cut. */
  overflow: string[];
  /** Blocks with a component that had no data to show. */
  empty: string[];
}

export interface Shot {
  /** JPEG pictures, top to bottom, each at most one screen tall. */
  images: Buffer[];
  /** Width and height of what was pictured, in CSS pixels (the whole page or the block). */
  width: number;
  height: number;
  /** Pixels from the top that the pictures cover; less than height when the page is taller than they can show. */
  shown: number;
  /** Where each picture starts and ends, in CSS pixels from the top of what was pictured. */
  tiles: { from: number; to: number }[];
  /** Device pixels per CSS pixel: 2 on a phone. */
  scale: number;
  problems: ShotProblems;
}

export interface PageRenderer {
  /** Whether a browser starts. Known after the first try; a failed one is tried again ten minutes later (a minute, if it had worked). */
  available(): Promise<boolean>;
  pdf(page: PdfPage): Promise<Buffer>;
  screenshot(page: ShotPage): Promise<Shot>;
  close(): Promise<void>;
}

/** Where the browser thinks the frame lives. The name never resolves: every request is answered here. */
const ORIGIN = 'http://render.invalid';
/** The frame's files: the only addresses the browser gets an answer for. */
const FRAME_FILES = /^\/(?:frame|static\/frame\/[\w.-]+|static\/vendor\/echarts\.min\.js|plugins\/[\w.-]+\/[\w./-]+|assets\/[\w.-]+\.woff2?)$/;
/** Where the frame asks for the team's own components; answered here from the page's input. */
const OWN_SRC = '/api/components/own/draft.js';
/** A page that takes longer (code in it that never ends) is given up. */
const RENDER_TIMEOUT = 60_000;
/** How long closing a page that was given up may take before the whole browser goes instead. */
const CLOSE_STUCK_MS = 5_000;
const IDLE_MS = 60_000;
const AT_ONCE = 2;
/** Drawings that may wait for a place; past them, a request is told the server is busy. */
export const MAX_WAITING = 20;
/** How long a drawing waits for a place before it is told the server is busy. */
export const WAIT_MS = 30_000;
/** A browser is started afresh after this many pages, or this long, so what it leaks stays small. */
const PAGES_PER_BROWSER = 200;
const BROWSER_LIFE_MS = 60 * 60_000;
/** After a page made outside the platform says it has its data, the time its own code gets to draw. */
const PAGE_SETTLE_MS = 800;
const RECHECK_MS = 10 * 60_000;
/** A browser that started before and then failed is tried again sooner: it was likely a passing failure. */
const RECHECK_AFTER_WORKING_MS = 60_000;

/** Sheets are landscape, which suits dashboards: widths in millimetres. */
const PAPER = { a4: { format: 'A4', width: 297 }, letter: { format: 'Letter', width: 279.4 } } as const;
const MARGIN_MM = 10;
const PX_PER_MM = 96 / 25.4;

/**
 * Screens a picture is taken on, in CSS pixels, and the height of each
 * picture. Each one stays under what the model reads without shrinking it
 * (about 1.15 million pixels, 1,568 on the long side), so text stays legible.
 */
const DEVICES: Record<ShotDevice, { width: number; height: number; scale: number; tile: number }> = {
  desktop: { width: 1280, height: 900, scale: 1, tile: 880 },
  phone: { width: 390, height: 844, scale: 2, tile: 700 },
};
/** Pictures of one page at most: a taller page is shown from its top, and the answer says how much is left. */
export const MAX_SHOTS = 4;
/** Room around a block pictured alone. */
const BLOCK_MARGIN = 8;
const JPEG_QUALITY = 80;

/** Countries that print on US Letter; the rest of the world uses A4. */
const LETTER = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'CR', 'GT', 'PA', 'DO', 'PR', 'SV', 'NI', 'HN']);

/** The paper of a locale's country: Letter in the Americas that use it, A4 elsewhere. */
export function paperFor(locale: string): 'a4' | 'letter' {
  try {
    const region = new Intl.Locale(locale).maximize().region;
    return region && LETTER.has(region) ? 'letter' : 'a4';
  } catch {
    return 'a4';
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The few browser objects the page functions below touch. They run in the
// browser, not here; the server is compiled without the DOM's types.
interface PageElement {
  textContent: string | null;
  className: string;
  style: { cssText: string; overflow: string };
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  appendChild(child: PageElement): void;
  getAttribute(name: string): string | null;
  querySelector(selector: string): PageElement | null;
  querySelectorAll(selector: string): ArrayLike<PageElement>;
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
}
declare const window: {
  __ptReady?: boolean;
  __ptDrawn?: { type: string; message?: unknown } | null;
  __ptFiles(asked: unknown): Promise<{ texts: string[]; css?: string }>;
  scrollX: number;
  scrollY: number;
  addEventListener(type: 'message', listener: (event: { source: unknown; data: unknown }) => void): void;
  postMessage(message: unknown, target: string): void;
};
declare const document: {
  title: string;
  fonts: { ready: Promise<unknown>; forEach(cb: (face: { load(): Promise<unknown> }) => void): void };
  documentElement: PageElement;
  body: PageElement & { firstChild: unknown; insertBefore(child: PageElement, before: unknown): void };
  createElement(tag: string): PageElement;
  querySelector(selector: string): PageElement | null;
  querySelectorAll(selector: string): ArrayLike<PageElement>;
};
declare function getComputedStyle(el: PageElement): { overflowX: string };
declare function requestAnimationFrame(cb: () => void): number;

/**
 * Runs in the page before its own scripts. The frame talks to its parent,
 * which here is the page itself: this answers it as the web app does (the
 * scripts' text, which the frame's policy allows by hash) and notes when it is
 * ready and when it drew the page.
 */
function listen() {
  window.addEventListener('message', (event) => {
    const d = event.data as { type?: unknown } | null;
    if (event.source !== window || !d || typeof d !== 'object') return;
    if (d.type === 'scripts-needed') {
      window.__ptFiles(d).then(
        (files) => window.postMessage({ type: 'scripts', texts: files.texts, css: files.css }, '*'),
        // Unanswered, the frame loads the same files by address after a moment.
        () => undefined,
      );
    } else if (d.type === 'ready') window.__ptReady = true;
    else if (d.type === 'rendered' || d.type === 'error') window.__ptDrawn = d as { type: string; message?: unknown };
  });
}

/** Loads every font the page declares, so text is measured and printed in it. */
function loadFonts() {
  const loading: Promise<unknown>[] = [];
  document.fonts.forEach((face) => loading.push(face.load().catch(() => null)));
  return Promise.all(loading);
}

function draw(payload: Record<string, unknown>) {
  window.__ptDrawn = null;
  window.postMessage({ type: 'render', ...payload }, '*');
}

/** Gives a page made outside the platform its data, as the web app does. */
function givePage(state: Record<string, unknown>) {
  window.__ptDrawn = null;
  window.postMessage({ type: 'pt-page', state }, '*');
}

/** The title and lines above the page, in the page's own colors and fonts. */
function writeHeading(heading: { title: string; lines: string[] }) {
  document.title = heading.title;
  const head = document.createElement('header');
  head.className = 'pt-pdf-head';
  // A page made outside the platform has none of its colors or fonts: each has its own fallback.
  head.style.cssText = 'padding: 2px 2px 12px; margin-bottom: 12px; border-bottom: 1px solid var(--line, #e2e5e9); color: var(--ink, #15171b); font-family: var(--font, system-ui, sans-serif);';
  const title = document.createElement('h1');
  title.textContent = heading.title;
  title.style.cssText = 'margin: 0 0 4px; font-family: var(--display, inherit); font-size: 22px; line-height: 1.25; font-weight: 600;';
  head.appendChild(title);
  for (const line of heading.lines) {
    const p = document.createElement('p');
    p.textContent = line;
    p.style.cssText = 'margin: 0; font-size: 12px; color: var(--muted, #585e68);';
    head.appendChild(p);
  }
  document.body.insertBefore(head, document.body.firstChild);
}

/** Waits for fonts and two frames, so charts that resize after the first drawing are done. */
function settle() {
  return document.fonts.ready.then(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/**
 * The drawn page measured for a picture, and what is wrong in it: components
 * that failed, content wider than its block, components without data. The
 * frame never scrolls itself (its parent sizes it), so it is opened up first.
 */
function inspect(block: string | null) {
  document.documentElement.style.overflow = 'visible';
  const problems: { errors: { block: string; message: string }[]; overflow: string[]; empty: string[] } = { errors: [], overflow: [], empty: [] };
  const blocks = Array.from(document.querySelectorAll('main.pt-page > [data-block]'));
  for (const el of blocks) {
    const name = el.getAttribute('data-block') ?? '';
    if (block !== null && name !== block) continue;
    for (const error of Array.from(el.querySelectorAll('.pt-error'))) problems.errors.push({ block: name, message: (error.textContent ?? '').trim().slice(0, 300) });
    let wide = el.scrollWidth > el.clientWidth + 1;
    if (!wide) {
      for (const inner of Array.from(el.querySelectorAll('*'))) {
        const x = getComputedStyle(inner).overflowX;
        if ((x === 'auto' || x === 'scroll') && inner.scrollWidth > inner.clientWidth + 1) {
          wide = true;
          break;
        }
      }
    }
    if (wide) problems.overflow.push(name);
    if (el.querySelector('.pt-empty')) problems.empty.push(name);
  }
  const page = document.documentElement;
  const target = block === null ? null : (blocks.find((el) => el.getAttribute('data-block') === block) ?? null);
  const box = target ? target.getBoundingClientRect() : null;
  // Down to the end of the page's content: the window is taller than a short page.
  const main = document.querySelector('main.pt-page');
  const end = main ? main.getBoundingClientRect() : null;
  return {
    problems,
    found: block === null || target !== null,
    page: { width: page.scrollWidth, height: end ? Math.ceil(end.y + end.height + window.scrollY) + 2 : page.scrollHeight },
    box: box ? { x: box.x + window.scrollX, y: box.y + window.scrollY, width: box.width, height: box.height } : null,
  };
}

/** What the frame asks for: its scripts and stylesheet by address and version. Anything else is refused. */
function askedFiles(asked: unknown): { scripts: string[]; style: string | null } | null {
  if (!asked || typeof asked !== 'object') return null;
  const a = asked as { scripts?: unknown; style?: unknown };
  const address = (f: unknown) =>
    f && typeof f === 'object' && typeof (f as { src?: unknown }).src === 'string' && typeof (f as { v?: unknown }).v === 'string'
      ? `${(f as { src: string }).src}?v=${encodeURIComponent((f as { v: string }).v)}`
      : null;
  if (!Array.isArray(a.scripts) || a.scripts.length > 50) return null;
  const scripts = a.scripts.map(address);
  if (scripts.some((s) => s === null)) return null;
  return { scripts: scripts as string[], style: a.style ? address(a.style) : null };
}

/**
 * WebSockets go nowhere: routes see a page's requests, never its sockets, so
 * each one is answered here, closed, before it reaches any server.
 */
async function closeWebSockets(context: BrowserContext): Promise<void> {
  await context.routeWebSocket(
    () => true,
    (ws) => ws.close({ code: 1008, reason: 'The platform reaches nothing from here.' }),
  );
}

/** Where the pictures of a region start, top to bottom: each at most tile tall, MAX_SHOTS at most. */
export function tilesOf(top: number, height: number, tile: number): { y: number; height: number }[] {
  const out: { y: number; height: number }[] = [];
  for (let y = 0; y < height && out.length < MAX_SHOTS; y += tile) out.push({ y: top + y, height: Math.min(tile, height - y) });
  return out;
}

/** What Chromium says when the machine has no sandbox to give it: no user namespaces, no setuid helper, run as root. */
const NO_SANDBOX_HERE = /no usable sandbox|sandbox helper|setuid sandbox|suid sandbox|without --no-sandbox|user namespace|new namespace/i;

/**
 * Starts Chromium in its sandbox and, only where the machine has none to give
 * (and that is allowed), without it. Every other failure, such as the launch
 * timing out under load or no browser installed, is thrown as it is, so the
 * sandbox is never given up for good: each start tries it first.
 */
export async function launchSandboxed<B>(
  launch: (sandbox: boolean) => Promise<B>,
  requireSandbox: boolean,
): Promise<{ browser: B; sandboxed: true } | { browser: B; sandboxed: false; why: string }> {
  try {
    return { browser: await launch(true), sandboxed: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!NO_SANDBOX_HERE.test(message)) throw err;
    const why = message.split('\n').find((line) => NO_SANDBOX_HERE.test(line))?.trim() ?? message.split('\n')[0]!;
    if (requireSandbox) throw new Error(`Chromium could not start in its sandbox, and PDF_BROWSER_SANDBOX=required: ${why}`, { cause: err });
    return { browser: await launch(false), sandboxed: false, why };
  }
}

export function createPageRenderer(
  plugins: PluginRegistry,
  /**
   * launchArgs: more of Chromium's switches (tests, to reach this machine as if it were another site).
   * requireSandbox: draw nothing where Chromium cannot start in its sandbox.
   */
  options: { executablePath?: string | undefined; launchArgs?: string[] | undefined; requireSandbox?: boolean | undefined; timeoutMs?: number; waitMs?: number } = {},
): PageRenderer {
  const renderTimeout = options.timeoutMs ?? RENDER_TIMEOUT;
  const waitLimit = options.waitMs ?? WAIT_MS;
  // The frame's files, served by the same routes as the app's, without its pages or API.
  const files = new Hono();
  staticRoutes(files, plugins);

  async function serve(address: string): Promise<Response | null> {
    const url = new URL(address, ORIGIN);
    if (url.origin !== ORIGIN || !FRAME_FILES.test(url.pathname)) return null;
    const res = await files.fetch(new Request(url));
    return res.ok ? res : null;
  }

  async function text(address: string): Promise<string> {
    const res = await serve(address);
    if (!res) throw new Error(`No frame file at ${address}`);
    return res.text();
  }

  let browser: Promise<Browser> | null = null;
  /** Whether the browser last started ran in its sandbox: said in the log when that changes. */
  let sandboxed = true;
  let checked: { ok: boolean; at: number } | null = null;
  /** A browser started at least once: a later failure is retried sooner. */
  let worked = false;
  let idle: NodeJS.Timeout | null = null;
  let running = 0;
  let runningBackground = 0;
  /** Pages drawn by the browser now running, and when it started. */
  let pages = 0;
  let startedAt = 0;
  const waiting: { lane: Lane; go: () => void }[] = [];

  function start(): Promise<Browser> {
    if (browser) return browser;
    const launching = import('playwright-core').then(async ({ chromium }) => {
      const launch = (sandbox: boolean) =>
        chromium.launch({
          headless: true,
          timeout: 30_000,
          // Pages run code people wrote: in Chromium's own sandbox, where the machine allows one.
          chromiumSandbox: sandbox,
          ...(options.executablePath ? { executablePath: options.executablePath } : {}),
          // Nothing the page does reaches the network: no name lookups ahead of time, no WebRTC outside a proxy.
          args: ['--dns-prefetch-disable', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', ...(options.launchArgs ?? [])],
        });
      const started = await launchSandboxed(launch, options.requireSandbox === true);
      if (!started.sandboxed && sandboxed) {
        log.warn(
          'render',
          'Chromium could not start in its sandbox, so it runs without it. In a container, allow unprivileged user namespaces (or run Chromium apart) to keep the pages it draws sandboxed, or set PDF_BROWSER_SANDBOX=required to draw nothing without it',
          { why: started.why },
        );
      } else if (started.sandboxed && !sandboxed) log.info('render', 'Chromium starts in its sandbox again');
      sandboxed = started.sandboxed;
      return started.browser;
    });
    browser = launching;
    pages = 0;
    startedAt = Date.now();
    launching.then(
      (b) =>
        b.on('disconnected', () => {
          if (browser === launching) browser = null;
        }),
      (err: unknown) => {
        if (browser === launching) browser = null;
        checked = { ok: false, at: Date.now() };
        log.warn('render', 'The browser did not start', { error: errorText(err).split('\n')[0] });
      },
    );
    return launching;
  }

  function stop() {
    const b = browser;
    browser = null;
    void b?.then((x) => x.close()).catch(() => undefined);
  }

  function stopWhenIdle() {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      idle = null;
      if (!running) stop();
    }, IDLE_MS);
    idle.unref();
  }

  /** Gives free places to those waiting, in order; an unattended drawing never takes the last place. */
  function dispatch() {
    for (let i = 0; i < waiting.length && running < AT_ONCE; ) {
      const w = waiting[i]!;
      if (w.lane === 'background' && runningBackground >= AT_ONCE - 1) {
        i++;
        continue;
      }
      waiting.splice(i, 1);
      running++;
      if (w.lane === 'background') runningBackground++;
      w.go();
    }
  }

  async function take(lane: Lane) {
    if (idle) {
      clearTimeout(idle);
      idle = null;
    }
    if (waiting.length >= MAX_WAITING) throw busy();
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve, reject) => {
      const me = {
        lane,
        go: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      waiting.push(me);
      // Places are given in one synchronous step, so nobody slips in between.
      dispatch();
      if (!waiting.includes(me)) return;
      timer = setTimeout(() => {
        const at = waiting.indexOf(me);
        if (at < 0) return;
        waiting.splice(at, 1);
        reject(busy());
      }, waitLimit);
      timer.unref();
    });
  }

  function leave(lane: Lane) {
    running--;
    if (lane === 'background') runningBackground--;
    // An old browser is started afresh once nothing is drawn on it.
    if (!running && browser && (pages >= PAGES_PER_BROWSER || Date.now() - startedAt >= BROWSER_LIFE_MS)) stop();
    dispatch();
    if (!running) stopWhenIdle();
  }

  /**
   * A browser page with a page made outside the platform in it, given its
   * data. Every request is answered from the page's own files (and the
   * platform's script); anything else is refused, as for a page not allowed.
   */
  async function openPage(
    b: Browser,
    input: DrawnPage & { page: NonNullable<DrawnPage['page']> },
    screen: { width: number; height: number; scale: number; mobile: boolean; media: 'print' | 'screen'; theme: 'light' | 'dark' },
    opened: (c: BrowserContext) => void,
  ): Promise<Page> {
    const context = await b.newContext({
      viewport: { width: screen.width, height: screen.height },
      deviceScaleFactor: screen.scale,
      isMobile: screen.mobile,
      hasTouch: screen.mobile,
      reducedMotion: 'reduce',
      colorScheme: screen.theme,
      serviceWorkers: 'block',
      acceptDownloads: false,
      locale: input.locale,
    });
    opened(context);
    context.setDefaultTimeout(RENDER_TIMEOUT);
    await closeWebSockets(context);
    const files = new Map(input.page.files.map((f) => [f.path, f.content]));
    const folder = '/page/drawn/';
    // The policy the web serves the page's files with, closed: its own files only, in an opaque origin.
    const headers = {
      'content-security-policy': pageCsp({ folders: [`${ORIGIN}${folder}`], open: false, sites: [], ancestors: [] }),
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
    };
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== 'GET' || url.origin !== ORIGIN || !url.pathname.startsWith(folder)) return route.abort('blockedbyclient');
      let path: string;
      try {
        path = decodeURIComponent(url.pathname.slice(folder.length));
      } catch {
        return route.abort('blockedbyclient');
      }
      if (path === BRIDGE_FILE) return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', headers, body: PAGE_BRIDGE });
      const content = files.get(path);
      const type = pageFileType(path);
      if (!content || !type) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' });
      const body = type.startsWith('text/html') ? withBridge(content.toString('utf8'), `${folder}${BRIDGE_FILE}`) : content;
      return route.fulfill({ status: 200, contentType: type, headers, body });
    });
    await context.addInitScript(listen);
    const page = await context.newPage();
    await page.emulateMedia({ media: screen.media });
    await page.goto(`${ORIGIN}${folder}${input.page.entry.split('/').map(encodeURIComponent).join('/')}`);
    await page.waitForFunction(() => window.__ptReady === true);
    await page.evaluate(givePage, {
      data: input.data,
      filters: input.filters,
      locale: input.locale,
      currency: input.currency,
      theme: screen.theme,
    });
    await page.waitForFunction(() => window.__ptDrawn);
    // Its own code may still be drawing (charts that grow into place): a moment more.
    await page.waitForTimeout(PAGE_SETTLE_MS);
    return page;
  }

  /** A browser page with the frame in it, the dashboard drawn and settled. */
  async function open(
    b: Browser,
    input: DrawnPage,
    screen: { width: number; height: number; scale: number; mobile: boolean; media: 'print' | 'screen'; theme: 'light' | 'dark' },
    opened: (c: BrowserContext) => void,
  ): Promise<Page> {
    if (input.page) return openPage(b, { ...input, page: input.page }, screen, opened);
    const context = await b.newContext({
      viewport: { width: screen.width, height: screen.height },
      deviceScaleFactor: screen.scale,
      isMobile: screen.mobile,
      hasTouch: screen.mobile,
      reducedMotion: 'reduce',
      colorScheme: screen.theme,
      serviceWorkers: 'block',
      acceptDownloads: false,
      locale: input.locale,
    });
    opened(context);
    context.setDefaultTimeout(RENDER_TIMEOUT);
    await closeWebSockets(context);
    // The team's own components: served here, at the address and with the hash the frame's policy names.
    const own = input.components ? { src: OWN_SRC, code: input.components, sha: createHash('sha256').update(input.components).digest('base64') } : null;
    const ownText = (address: string) => (own && address.split('?')[0] === own.src ? own.code : null);
    await context.route('**/*', async (route) => {
      const request = route.request();
      const mine = request.method() === 'GET' ? ownText(new URL(request.url()).pathname) : null;
      if (mine !== null) return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: mine });
      const res = request.method() === 'GET' ? await serve(request.url()).catch(() => null) : null;
      if (!res) return route.abort('blockedbyclient');
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
    await context.exposeBinding('__ptFiles', async (_source, asked: unknown) => {
      const wanted = askedFiles(asked);
      if (!wanted) throw new Error('Not files of the frame');
      return { texts: await Promise.all(wanted.scripts.map((a) => ownText(a) ?? text(a))), ...(wanted.style ? { css: await text(wanted.style) } : {}) };
    });
    await context.addInitScript(listen);
    const page = await context.newPage();
    // For paper, drawn in the print colors from the start, so nothing is laid out again when printing.
    await page.emulateMedia({ media: screen.media });
    const ownParams = own ? `&components=${encodeURIComponent(own.src)}&csha=${own.sha.replace(/\+/g, '-').replace(/\//g, '_').replace(/=$/, '')}` : '';
    await page.goto(`${ORIGIN}/frame?plugins=${encodeURIComponent(input.plugins.join(','))}${ownParams}`);
    await page.waitForFunction(() => window.__ptReady === true);
    await page.evaluate(loadFonts);
    await page.evaluate(draw, {
      html: input.html,
      data: input.data,
      filters: input.filters,
      ...(input.assets ? { assets: input.assets } : {}),
      theme: screen.theme,
      locale: input.locale,
      currency: input.currency,
      // On paper and in pictures a story or a summary shows every chapter and scene, nothing moving.
      still: true,
      ...(input.tab ? { tab: input.tab } : {}),
      ...(input.look ? { look: input.look } : {}),
      ...(input.design ? { design: input.design } : {}),
    });
    const drawn = await (await page.waitForFunction(() => window.__ptDrawn)).jsonValue();
    if (drawn && drawn.type === 'error') throw new Error(`The page could not be drawn: ${String(drawn.message ?? '')}`);
    return page;
  }

  async function print(b: Browser, input: PdfPage, opened: (c: BrowserContext) => void): Promise<Buffer> {
    const paper = PAPER[input.paper];
    // The page is laid out at the width it prints at, so charts are drawn at their printed size.
    const width = Math.floor((paper.width - 2 * MARGIN_MM) * PX_PER_MM);
    const page = await open(b, input, { width, height: 800, scale: 1, mobile: false, media: 'print', theme: 'light' }, opened);
    await page.evaluate(writeHeading, input.heading);
    await page.evaluate(settle);
    return page.pdf({
      format: paper.format,
      landscape: true,
      printBackground: true,
      margin: { top: `${MARGIN_MM}mm`, right: `${MARGIN_MM}mm`, bottom: `${MARGIN_MM + 4}mm`, left: `${MARGIN_MM}mm` },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;margin:0 ${MARGIN_MM}mm;display:flex;justify-content:space-between;gap:16px;font-family:Arial,sans-serif;font-size:8px;color:#585e68;"><span>${esc(input.footer)}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
    });
  }

  async function picture(b: Browser, input: ShotPage, opened: (c: BrowserContext) => void): Promise<Shot> {
    const device = DEVICES[input.device];
    const mobile = input.device === 'phone';
    const page = await open(b, input, { width: device.width, height: device.height, scale: device.scale, mobile, media: 'screen', theme: input.theme }, opened);
    await page.evaluate(settle);
    const seen = await page.evaluate(inspect, input.block ?? null);
    if (!seen.found) throw new Error(`Block "${input.block}" is not on the page drawn.`);
    // The whole page, or the block with a little room around it.
    const region = seen.box
      ? {
          x: Math.max(0, Math.floor(seen.box.x - BLOCK_MARGIN)),
          y: Math.max(0, Math.floor(seen.box.y - BLOCK_MARGIN)),
          width: Math.min(seen.page.width, Math.ceil(seen.box.width + 2 * BLOCK_MARGIN)),
          height: Math.ceil(seen.box.height + 2 * BLOCK_MARGIN),
        }
      : { x: 0, y: 0, width: Math.min(seen.page.width, device.width), height: seen.page.height };
    const images: Buffer[] = [];
    const tiles = tilesOf(region.y, region.height, device.tile);
    for (const tile of tiles) {
      images.push(
        await page.screenshot({
          type: 'jpeg',
          quality: JPEG_QUALITY,
          fullPage: true,
          animations: 'disabled',
          caret: 'hide',
          clip: { x: region.x, y: tile.y, width: region.width, height: tile.height },
        }),
      );
    }
    return {
      images,
      width: region.width,
      height: region.height,
      shown: Math.min(region.height, MAX_SHOTS * device.tile),
      tiles: tiles.map((t) => ({ from: t.y - region.y, to: t.y - region.y + t.height })),
      scale: device.scale,
      problems: seen.problems,
    };
  }

  /**
   * Runs one drawing with a place in the browser. One that takes too long is
   * given up: its page closes, and the browser goes too only when the page does
   * not, so another drawing in the same browser is not lost with it.
   */
  async function run<T>(kind: 'pdf' | 'picture', lane: Lane, work: (b: Browser, opened: (c: BrowserContext) => void) => Promise<T>): Promise<T> {
    const began = performance.now();
    try {
      await take(lane);
    } catch (err) {
      metrics.renders.inc({ kind, outcome: 'busy' });
      throw err;
    }
    let context: BrowserContext | null = null;
    let timer: NodeJS.Timeout | undefined;
    let outcome = 'error';
    try {
      const b = await start();
      checked = { ok: true, at: Date.now() };
      worked = true;
      pages++;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          outcome = 'timeout';
          const stuck = context as BrowserContext | null;
          context = null;
          // A page stuck in its own code is closed; if even that does not answer, the browser goes.
          void closeWithin(stuck, CLOSE_STUCK_MS).then((closed) => {
            if (!closed) stop();
          });
          reject(tooLong());
        }, renderTimeout);
      });
      const done = await Promise.race([work(b, (c) => (context = c)), timeout]);
      outcome = 'ok';
      return done;
    } finally {
      clearTimeout(timer);
      await (context as BrowserContext | null)?.close().catch(() => undefined);
      metrics.renders.inc({ kind, outcome });
      metrics.renderSeconds.observe({ kind }, (performance.now() - began) / 1000);
      leave(lane);
    }
  }

  return {
    async available() {
      if (checked && (checked.ok || Date.now() - checked.at < (worked ? RECHECK_AFTER_WORKING_MS : RECHECK_MS))) return checked.ok;
      try {
        await start();
        checked = { ok: true, at: Date.now() };
        if (!running) stopWhenIdle();
        return true;
      } catch {
        return false;
      }
    },

    pdf: (input) => run('pdf', input.lane ?? 'interactive', (b, opened) => print(b, input, opened)),

    screenshot: (input) => run('picture', input.lane ?? 'interactive', (b, opened) => picture(b, input, opened)),

    async close() {
      if (idle) clearTimeout(idle);
      idle = null;
      const b = browser;
      browser = null;
      await b?.then((x) => x.close()).catch(() => undefined);
    },
  };
}
