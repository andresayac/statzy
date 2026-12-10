import { useId, useState, type FormEvent } from 'react';
import { markdownToHtml } from '../../../../src/shared/markdown-html';
import { FormActions } from '../../forms';
import { t } from '../../i18n';
import { Dialog } from '../../ui';
import type { BlockInsert } from './BlockLibrary';
import { freeName } from './insert';

/** Longest text a block written by hand may have, in characters (the insert takes 20,000 of HTML). */
const MAX_TEXT = 8_000;

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A block of text written by hand: a title and the text, with the marks people already know from chats and
 * documents (# headings, lists, **bold**, [links](https://…)). It becomes the page's own elements as it is added;
 * after that it is changed by typing over it on the canvas, like any text of the page.
 */
export function TextBlockDialog(props: {
  /** Every block's name, of all tabs: the new one takes its title, or another name when that one is taken. */
  names: string[];
  onInsert: (insert: BlockInsert) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const empty = !title.trim() && !text.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (empty) return;
    const heading = title.trim().replace(/\s+/g, ' ').slice(0, 120);
    const body = markdownToHtml(text.slice(0, MAX_TEXT));
    const html = [heading ? `<h2 class="title">${escape(heading)}</h2>` : '', body].filter(Boolean).join('\n  ');
    props.onInsert({ block: freeName(heading.slice(0, 60) || t('studio.text.title'), props.names), width: 'full', html });
    props.onClose();
  };
  return (
    <Dialog onClose={props.onClose} labelledBy={`${uid}-title`} className="text-block-dialog">
      <div className="modal-head">
        <h2 id={`${uid}-title`}>{t('studio.write.title')}</h2>
      </div>
      <form className="modal-body stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor={`${uid}-heading`}>{t('studio.write.heading')}</label>
          <input id={`${uid}-heading`} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} data-autofocus />
        </div>
        <div className="field">
          <label htmlFor={`${uid}-text`}>{t('studio.write.text')}</label>
          <textarea id={`${uid}-text`} rows={10} value={text} maxLength={MAX_TEXT} aria-describedby={`${uid}-hint`} onChange={(e) => setText(e.target.value)} />
          <span id={`${uid}-hint`} className="muted small">
            {t('studio.write.hint')}
          </span>
        </div>
        <FormActions busy={false} submit={t('studio.write.add')} disabled={empty} onCancel={props.onClose} end />
      </form>
    </Dialog>
  );
}
