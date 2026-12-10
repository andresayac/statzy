import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { StudioOutline } from '../../../web/src/pages/dashboard/StudioOutline';
import type { BlockInsert } from '../../../web/src/pages/dashboard/BlockLibrary';

/** The studio's Text tile: a box to write a text in, with the marks of a chat, added as a block of the page. */

function outline(names: string[] = ['Sales']) {
  const onInsert = vi.fn<(insert: BlockInsert) => void>();
  render(
    <StudioOutline
      blocks={[]}
      picked={null}
      onPick={() => undefined}
      canAsk={false}
      onPrepare={() => undefined}
      onInsert={onInsert}
      sources={{}}
      names={names}
      plugins={['core']}
      locale="en-US"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Text' }));
  return onInsert;
}

describe('a text written by hand', () => {
  it('is added as a block named by its title, its marks as the page’s elements', () => {
    const onInsert = outline(['Notes']);
    const dialog = screen.getByRole('dialog', { name: 'Write a text' });
    const add = screen.getByRole('button', { name: 'Add text' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Title (optional)'), { target: { value: 'Notes' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Revenue is **{{sales.revenue|money0}}**.\n\n- one\n- [CRM](https://crm.example.com/)' } });
    fireEvent.click(add);
    expect(onInsert).toHaveBeenCalledWith({
      block: 'Notes 2',
      width: 'full',
      html: '<h2 class="title">Notes</h2>\n  <p>Revenue is <strong>{{sales.revenue|money0}}</strong>.</p>\n  <ul>\n    <li>one</li>\n    <li><a href="https://crm.example.com/">CRM</a></li>\n  </ul>',
    });
    expect(dialog.isConnected).toBe(false);
  });

  it('without a title is a text block, and Cancel adds nothing', () => {
    const onInsert = outline([]);
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Just <b>words</b>' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));
    expect(onInsert).toHaveBeenLastCalledWith({ block: 'Text', width: 'full', html: '<p>Just &lt;b&gt;words&lt;/b&gt;</p>' });
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'More' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onInsert).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
