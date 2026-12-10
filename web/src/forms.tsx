import { useCallback, useId, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { t } from './i18n';
import { useUnsaved } from './tabs';
import { ErrorText, SavedMark } from './ui';

/**
 * The pieces every form is made of, so they all behave the same: a field tied
 * to its name, hint and error; the row of buttons that ends a form; and the
 * values of a form, with whether they changed (a tab with changes not saved
 * asks before it closes). Classes are the ones forms already use (.field,
 * .row, .btn).
 */

/** What a field's control takes to be tied to its name, its hint and its error. */
export interface FieldControl {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
}

/**
 * A field: its name over its control, a hint under it, and its error. The control gets an id of this page's own
 * (useId: the same page may be open in two tabs) and is described by the hint and the error.
 */
export function Field(props: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | undefined;
  /** Its name and its control side by side. */
  inline?: boolean;
  className?: string;
  children: (control: FieldControl) => ReactNode;
}) {
  const id = useId();
  const hintId = props.hint ? `${id}-hint` : undefined;
  const errorId = props.error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ');
  const control: FieldControl = { id, ...(describedBy ? { 'aria-describedby': describedBy } : {}), ...(props.error ? { 'aria-invalid': true as const } : {}) };
  return (
    <div className={`field${props.inline ? ' inline' : ''}${props.className ? ` ${props.className}` : ''}`}>
      <label htmlFor={id}>{props.label}</label>
      {props.children(control)}
      {props.hint && (
        <span id={hintId} className="muted small">
          {props.hint}
        </span>
      )}
      <ErrorText small id={errorId}>
        {props.error}
      </ErrorText>
    </div>
  );
}

/**
 * The end of a form: its error, then its buttons. In a dialog or a panel (end) they sit on the right, Cancel
 * first; in a form within a page, the button that saves comes first. saved shows the short "Saved" beside them.
 */
export function FormActions(props: {
  busy: boolean;
  error?: string;
  /** The words of the button that submits (Save, Add…); busyLabel while it works, if it has one. */
  submit: string;
  busyLabel?: string;
  /** Nothing to submit yet (a required choice not made, nothing changed). */
  disabled?: boolean;
  onCancel?: () => void;
  saved?: boolean;
  end?: boolean;
}) {
  const submit = (
    <button key="submit" type="submit" className="btn btn-primary" disabled={props.busy || props.disabled}>
      {props.busy && props.busyLabel ? props.busyLabel : props.submit}
    </button>
  );
  const cancel = props.onCancel && (
    <button key="cancel" type="button" className="btn btn-ghost" onClick={props.onCancel}>
      {t('common.cancel')}
    </button>
  );
  return (
    <>
      <ErrorText>{props.error}</ErrorText>
      <div className={props.end ? 'row end' : 'row'}>
        {props.end ? [cancel, submit] : [submit, cancel]}
        {props.saved !== undefined && <SavedMark show={props.saved} />}
      </div>
    </>
  );
}

/**
 * The values of a form, kept together: set one, bind a text field or a select to one, and whether any differs
 * from what the form started with. While one does, the page's tab asks before it closes (useUnsaved); reset
 * after saving takes the saved values as the new start.
 */
export function useForm<T extends object>(initial: T, options: { guard?: boolean } = {}) {
  const start = useRef(initial);
  // Bumped when the start moves (reset), so what changed is worked out again even when the values did not move.
  const [started, setStarted] = useState(0);
  const [values, setValues] = useState<T>(initial);
  const set = useCallback(<K extends keyof T>(key: K, value: T[K]) => setValues((v) => ({ ...v, [key]: value })), []);
  const patch = useCallback((change: Partial<T>) => setValues((v) => ({ ...v, ...change })), []);
  const bind = useCallback(
    <K extends keyof T>(key: K) => ({
      value: values[key] as T[K] & (string | number),
      onChange: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set(key, e.target.value as T[K]),
    }),
    [values, set],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- started says the start (a ref) moved.
  const dirty = useMemo(() => (Object.keys(values) as (keyof T)[]).some((k) => !same(values[k], start.current[k])), [values, started]);
  const saved = useUnsaved((options.guard ?? true) && dirty);
  const reset = useCallback(
    (next?: T) => {
      start.current = next ?? start.current;
      setValues(start.current);
      setStarted((n) => n + 1);
      saved();
    },
    [saved],
  );
  return { values, set, patch, bind, dirty, reset };
}

/** Values compared as a form sees them: lists and objects by what they hold. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
