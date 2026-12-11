import { useId, useState } from 'react';
import { chat } from '../../api';
import { relativeTime, t } from '../../i18n';
import { ErrorText, LoadFailed, useAction, useLoad } from '../../ui';

/**
 * What the assistant should know about the person, in their words: their region, the figures they follow, how they
 * like answers. Sent with each of their conversations in this team; the assistant may propose additions, which
 * reach here only when they confirm them.
 */
export function AssistantNotes({ onDone }: { onDone?: () => void }) {
  const id = useId();
  const { data, error, reload } = useLoad(() => chat.notes(), []);
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  if (!data) return error ? <LoadFailed error={error} retry={reload} compact /> : <p className="muted small">{t('app.loading')}</p>;
  const value = text ?? data.notes?.text ?? '';
  const changed = value !== (data.notes?.text ?? '');
  return (
    <form
      className="stack-tight assistant-notes"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          await chat.setNotes(value);
          setText(null);
          await reload();
          setSaved(true);
          onDone?.();
        });
      }}
    >
      <label htmlFor={`${id}-notes`}>
        <strong>{t('notes.title')}</strong>
      </label>
      <p className="muted small">{t('notes.intro')}</p>
      <textarea
        id={`${id}-notes`}
        rows={6}
        maxLength={data.max}
        value={value}
        placeholder={t('notes.placeholder')}
        onChange={(e) => {
          setText(e.target.value);
          setSaved(false);
        }}
      />
      <p className="muted small">
        {t('notes.count', { n: value.length, max: data.max })}
        {data.notes && <> · {t('notes.changed', { when: relativeTime(data.notes.updated_at) })}</>}
      </p>
      <ErrorText>{action.error}</ErrorText>
      <div className="row">
        <button type="submit" className="btn btn-small btn-primary" disabled={action.busy || !changed}>
          {t('notes.save')}
        </button>
        {saved && !changed && (
          <span className="muted small" role="status">
            {t('notes.saved')}
          </span>
        )}
      </div>
    </form>
  );
}
