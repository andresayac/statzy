import { t } from '../../i18n';
import { initials } from '../../ui';
import type { Present } from './useDraftPresence';

/** At most this many faces; the rest are counted. */
const FACES = 4;

/** What one person is doing on the draft, in words. */
export function presenceText(p: Present[number]): string {
  if (!p.editing) return t('live.looking', { name: p.name });
  return p.block ? t('live.editingBlock', { name: p.name, block: p.block }) : t('live.editing', { name: p.name });
}

/**
 * Who else has the draft open now, a face each (editing ones marked), and
 * the last change someone else saved. Nothing when the person is alone.
 */
export function PresenceBar({ people, changed }: { people: Present; changed: string | null }) {
  if (!people.length && !changed) return null;
  const rest = people.slice(FACES);
  return (
    <div className="presence" role="group" aria-label={t('live.here')}>
      {changed && (
        <span className="presence-changed muted small" role="status">
          {changed}
        </span>
      )}
      {people.length > 0 && (
        <ul className="presence-list">
          {people.slice(0, FACES).map((p) => (
            <li key={p.id} title={presenceText(p)}>
              <span className={`avatar small${p.editing ? ' is-editing' : ''}`} aria-hidden="true">
                {initials(p.name)}
              </span>
              <span className="sr-only">{presenceText(p)}</span>
            </li>
          ))}
          {rest.length > 0 && (
            <li className="presence-more" title={rest.map(presenceText).join('\n')}>
              +{rest.length}
              <span className="sr-only">{rest.map(presenceText).join(', ')}</span>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
