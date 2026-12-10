import { describe, expect, it } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field, FormActions, useForm } from '../../web/src/forms';
import { t } from '../../web/src/i18n';

/** The pieces forms are made of: a field tied to its name, hint and error; the buttons that end a form; its values. */

describe('Field', () => {
  it('ties its control to its name, its hint and its error', () => {
    render(
      <Field label="Address" hint="Where it posts" error="Not an address">
        {(a) => <input {...a} />}
      </Field>,
    );
    const input = screen.getByLabelText('Address');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const said = (input.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent);
    expect(said).toEqual(['Where it posts', 'Not an address']);
  });

  it('gives each copy of a page its own ids', () => {
    render(
      <>
        <Field label="Name">{(a) => <input {...a} />}</Field>
        <Field label="Name">{(a) => <input {...a} />}</Field>
      </>,
    );
    const [a, b] = screen.getAllByLabelText('Name');
    expect(a!.id).not.toBe(b!.id);
  });
});

describe('FormActions', () => {
  it('puts the button that saves first in a page, and Cancel first in a dialog', () => {
    const { rerender } = render(<FormActions busy={false} submit="Save" onCancel={() => undefined} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Save', t('common.cancel')]);
    rerender(<FormActions end busy submit="Save" busyLabel="Saving…" error="It failed" onCancel={() => undefined} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([t('common.cancel'), 'Saving…']);
    expect(screen.getByRole('alert').textContent).toContain('It failed');
  });
});

describe('useForm', () => {
  it('says whether anything changed since it started, and starts again from what was saved', async () => {
    const { result } = renderHook(() => useForm({ name: 'a', tags: ['x'] }));
    expect(result.current.dirty).toBe(false);
    act(() => result.current.set('name', 'b'));
    expect(result.current.dirty).toBe(true);
    act(() => result.current.set('name', 'a'));
    expect(result.current.dirty).toBe(false);
    act(() => result.current.patch({ tags: ['x', 'y'] }));
    expect(result.current.dirty).toBe(true);
    act(() => result.current.reset(result.current.values));
    expect(result.current.dirty).toBe(false);
    expect(result.current.values.tags).toEqual(['x', 'y']);
  });

  it('binds a text field to one of its values', async () => {
    function Form() {
      const form = useForm({ name: '' });
      return (
        <>
          <input aria-label="Name" {...form.bind('name')} />
          <p>{form.dirty ? 'changed' : 'as it was'}</p>
        </>
      );
    }
    render(<Form />);
    await userEvent.type(screen.getByLabelText('Name'), 'Ana');
    expect(screen.getByText('changed')).toBeTruthy();
  });
});
