import type { ComponentImpl } from '../../src/shared/component-context.js';

/**
 * The chart library, listed apart by the frame's page (src/http/static.ts): asked of the parent only when a page
 * has a component that draws charts, so a page of tables and figures starts without reading a megabyte of it.
 */
export function chartsLater(): { src: string; v: string } | null {
  try {
    const boot = JSON.parse(document.getElementById('pt-boot')?.textContent ?? 'null') as { charts?: { src?: unknown; v?: unknown } } | null;
    const c = boot?.charts;
    return c && typeof c.src === 'string' && typeof c.v === 'string' ? { src: c.src, v: c.v } : null;
  } catch {
    return null;
  }
}

/** Whether a page has a component that draws with the chart library; one that does not say counts as one that does. */
export function needsCharts(html: string, registry: ReadonlyMap<string, ComponentImpl>): boolean {
  for (const m of html.matchAll(/<(pt-[a-z][a-z0-9-]*)/g)) {
    const impl = registry.get(m[1]!);
    if (impl && impl.charts !== false) return true;
  }
  return false;
}

/**
 * Asks the parent for the chart library's text, as the bootstrap asks for the other scripts (the frame's policy
 * allows it by its hash), and runs it. With no answer (a parent of an older version), it loads it by address.
 */
export function loadCharts(file: { src: string; v: string }): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve();
    };
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: unknown; texts?: unknown } | null;
      if (e.source !== window.parent || d?.type !== 'scripts' || !Array.isArray(d.texts) || d.texts.length !== 1 || typeof d.texts[0] !== 'string') return;
      const script = document.createElement('script');
      script.textContent = d.texts[0];
      document.head.appendChild(script);
      finish();
    };
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ type: 'scripts-needed', scripts: [file] }, '*');
    const timer = setTimeout(() => {
      window.removeEventListener('message', onMessage);
      const script = document.createElement('script');
      script.src = file.src;
      script.onload = script.onerror = finish;
      document.head.appendChild(script);
    }, 3000);
  });
}
