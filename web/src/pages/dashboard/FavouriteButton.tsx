import { useState } from 'react';
import { Star } from 'lucide-react';
import { api } from '../../api';
import { t } from '../../i18n';
import { markFavourite } from '../../queries';
import { Icon } from '../../ui';

/**
 * A star that keeps a dashboard among the person's favourites, with their
 * account. It turns at once, in every list of the app too, and goes back if
 * the server refuses.
 */
export function FavouriteButton({ name, title, on, onChange, small }: { name: string; title: string; on: boolean; onChange?: (on: boolean) => void; small?: boolean }) {
  const [busy, setBusy] = useState(false);
  const toggle = () => {
    const next = !on;
    setBusy(true);
    onChange?.(next);
    markFavourite(name, next);
    api.setFavourite(name, next).then(
      () => setBusy(false),
      () => {
        setBusy(false);
        onChange?.(!next);
        markFavourite(name, !next);
      },
    );
  };
  const label = t(on ? 'fav.remove' : 'fav.add', { title });
  return (
    <button type="button" className={`btn btn-icon btn-ghost fav-btn${small ? ' btn-small' : ''}${on ? ' on' : ''}`} aria-pressed={on} aria-label={label} title={label} disabled={busy} onClick={toggle}>
      <Icon icon={Star} />
    </button>
  );
}
