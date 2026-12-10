import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Inspector, type Panel, type PanelTab } from '../../../web/src/pages/dashboard/Inspector';

/*
 * The side panel's tabs: those that do not fit its width go into a «More» menu,
 * and the open one always stays in the row. jsdom draws nothing, so the widths
 * are given: each tab 80 px, «More» 60 px, the row 300 px, no gap.
 */

const panels: PanelTab[] = [
  { id: 'assistant', label: 'Assistant' },
  { id: 'selection', label: 'Selection' },
  { id: 'comments', label: 'Comments' },
  { id: 'share', label: 'Share' },
  { id: 'assumptions', label: 'Assumptions', count: 2 },
];

let room = 300;
const widths = { offsetWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth'), clientWidth: Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth') };

beforeEach(() => {
  room = 300;
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('insp-more') ? 60 : 80;
    },
  });
  Object.defineProperty(Element.prototype, 'clientWidth', {
    configurable: true,
    get(this: Element) {
      return this.classList.contains('insp-tabs') ? room : 0;
    },
  });
});

afterEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', widths.offsetWidth!);
  Object.defineProperty(Element.prototype, 'clientWidth', widths.clientWidth!);
});

function draw(shown: Panel, onShow = vi.fn()) {
  const view = render(
    <Inspector panels={panels} shown={shown} studio={false} onShow={onShow} chat={null}>
      <p>body</p>
    </Inspector>,
  );
  return { ...view, onShow };
}

const inRow = () => screen.getAllByRole('tab').map((tab) => tab.textContent);

describe('Inspector tabs', () => {
  it('keeps the tabs that fit and puts the rest in «More», with their counts', () => {
    const { onShow } = draw('assistant');
    // 60 for «More», then 80 each while the total stays within 300: three tabs.
    expect(inRow()).toEqual(['Assistant', 'Selection', 'Comments']);
    const more = screen.getByRole('button', { name: 'More panels' });
    // The count of a panel out of the row shows on «More».
    expect(more.textContent).toContain('2');
    fireEvent.click(more);
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Share', 'Assumptions2']);
    fireEvent.click(items[1]!);
    expect(onShow).toHaveBeenCalledWith('assumptions');
  });

  it('always shows the open tab in the row, in its place', () => {
    draw('share');
    expect(inRow()).toEqual(['Assistant', 'Selection', 'Share']);
    expect(screen.getByRole('tab', { name: 'Share' }).getAttribute('aria-selected')).toBe('true');
  });

  it('has no «More» when every tab fits', () => {
    room = 500;
    draw('assistant');
    expect(inRow()).toHaveLength(5);
    expect(screen.queryByRole('button', { name: 'More panels' })).toBeNull();
  });

  it('moves with the arrow keys through every panel, those in «More» too', () => {
    const { onShow } = draw('comments');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Comments' }), { key: 'ArrowRight' });
    expect(onShow).toHaveBeenCalledWith('share');
  });
});
