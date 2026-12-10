import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../i18n';

/**
 * A long panel of sections (Share: a link, who sees it, emails, other teams, templates) with a line of jumps at its
 * top, one per section heading, so the one wanted is a click away instead of a long scroll. The headings are read
 * from what is drawn (each section loads on its own), and read again when they change.
 */
export function SectionJump({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [titles, setTitles] = useState<string[]>([]);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const read = () => {
      const next = Array.from(el.querySelectorAll('h3')).map((h) => h.textContent?.trim() ?? '');
      setTitles((now) => (now.join('\n') === next.join('\n') ? now : next));
    };
    read();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(read);
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);
  const go = (i: number) => {
    const heading = body.current?.querySelectorAll('h3')[i];
    if (!heading) return;
    // Only the panel scrolls: scrollIntoView would move the dashboard behind it too.
    const scroller = heading.closest<HTMLElement>('.inspector-body');
    if (scroller) {
      const top = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 12;
      scroller.scrollTo({ top, behavior: 'smooth' });
    } else heading.scrollIntoView({ block: 'start', behavior: 'smooth' });
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  };
  return (
    <>
      {titles.length > 2 && (
        <nav className="section-jump" aria-label={t('share.sections')}>
          {titles.map((title, i) => (
            <button key={`${i}-${title}`} type="button" className="chip-btn" onClick={() => go(i)}>
              {title}
            </button>
          ))}
        </nav>
      )}
      <div ref={body} className="section-jump-body">
        {children}
      </div>
    </>
  );
}
