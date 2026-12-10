import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BlockLibrary } from '../../../web/src/pages/dashboard/BlockLibrary';
import { api, datasets } from '../../../web/src/api';
import { t } from '../../../web/src/i18n';

/* Every component the team can use, by what it is for, drawn with sample data, and added to the page by hand. */

const specs = [
  {
    tag: 'pt-kpi',
    title: 'Key figure',
    description: 'One large number with a label. More words.',
    attributes: {
      label: { type: 'string', required: true, description: '' },
      data: { type: 'data', required: true, description: '' },
      value: { type: 'column', of: 'data', required: true, description: '' },
    },
    example: '<pt-kpi label="Sales" data="totals" value="sales"></pt-kpi>',
    sample: { totals: { columns: [{ name: 'sales', type: 'UInt32' }], rows: [[196]] } },
  },
  { tag: 'pt-sankey', title: 'Flow between stages', description: 'How volume flows from one stage to the next.', attributes: {}, example: '', sample: {} },
  {
    tag: 'pt-x-cohort',
    title: 'Cohort grid',
    description: 'The team’s own grid of cohorts.',
    attributes: { data: { type: 'data', description: 'One row per cohort.', required: true } },
    example: '',
    sample: {},
  },
];

const team = (names: string[]) => ({ connections: [], datasets: names.map((name) => ({ name, certified: false, description: '', connection: 'replica', parameters: [] })), can_manage: false, can_edit: true, team: 'demo/spain' });

const detail = (name: string) =>
  ({
    name,
    columns: [
      { name: 'campaign', type: 'String' },
      { name: 'sales', type: 'UInt64' },
    ],
  }) as never;

const open = (over: Partial<Parameters<typeof BlockLibrary>[0]> = {}) => {
  const props = { sources: {}, blocks: ['Summary'], plugins: ['core'], locale: 'en-US', canAsk: false, onPrepare: vi.fn(), onInsert: vi.fn(), onClose: vi.fn(), ...over };
  render(<BlockLibrary {...props} />);
  return props;
};

afterEach(() => vi.restoreAllMocks());

describe('the block library', () => {
  it('groups components by purpose, searches them, and asks the assistant for the one in focus when it is on', async () => {
    vi.spyOn(api, 'componentExamples').mockResolvedValue({ components: specs as never });
    vi.spyOn(api, 'teamData').mockResolvedValue(team([]) as never);
    const props = open({ canAsk: true });
    const dialog = await screen.findByRole('dialog', { name: 'Components' });
    expect(await within(dialog).findByRole('heading', { name: 'Key figures' })).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Flows' })).toBeTruthy();
    // A component of no known purpose (a plugin's, the team's own) is under More.
    expect(within(dialog).getByRole('heading', { name: 'More' })).toBeTruthy();
    expect(within(dialog).getByText('One large number with a label.')).toBeTruthy();
    // The one in focus is drawn with its sample data.
    expect(within(dialog).getByTitle(t('lib.preview', { title: 'Key figure' }))).toBeTruthy();
    await userEvent.type(within(dialog).getByRole('searchbox'), 'cohort');
    expect(within(dialog).queryByText('Key figure')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: /Cohort grid/ }));
    // Nothing to read: it says how to get data, and the assistant can still be asked.
    expect(within(dialog).getByText(t('lib.noData'))).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: t('lib.ask') }));
    expect(props.onPrepare).toHaveBeenCalledWith('Add a Cohort grid (pt-x-cohort) that shows ');
    expect(props.onClose).toHaveBeenCalled();
  });

  it('adds a component on a source of the page, its columns fitted to the data, under a name not taken', async () => {
    vi.spyOn(api, 'componentExamples').mockResolvedValue({ components: specs as never });
    vi.spyOn(api, 'teamData').mockResolvedValue(team(['sales_by_campaign']) as never);
    vi.spyOn(datasets, 'get').mockImplementation(async (name) => detail(name));
    const props = open({ start: 'pt-kpi', sources: { sales: { dataset: 'sales_by_campaign' } }, blocks: ['Key figure'] });
    const name = await screen.findByRole('textbox', { name: t('lib.name') });
    expect((name as HTMLInputElement).value).toBe('Key figure 2');
    await userEvent.click(screen.getByRole('button', { name: t('lib.add') }));
    await waitFor(() => expect(props.onInsert).toHaveBeenCalled());
    expect(props.onInsert).toHaveBeenCalledWith({ block: 'Key figure 2', width: 'third', html: '<pt-kpi label="Key figure 2" data="sales" value="sales"></pt-kpi>' });
  });

  it('adds one on a dataset the page does not read yet, as a new data source', async () => {
    vi.spyOn(api, 'componentExamples').mockResolvedValue({ components: specs as never });
    vi.spyOn(api, 'teamData').mockResolvedValue(team(['leads_by_day']) as never);
    vi.spyOn(datasets, 'get').mockImplementation(async (name) => detail(name));
    const props = open({ start: 'pt-kpi' });
    const data = await screen.findByRole('combobox', { name: t('lib.data') });
    await waitFor(() => expect((data as HTMLSelectElement).value).toBe('dataset:leads_by_day'));
    await userEvent.click(screen.getByRole('button', { name: t('lib.add') }));
    await waitFor(() => expect(props.onInsert).toHaveBeenCalled());
    expect(props.onInsert).toHaveBeenCalledWith(expect.objectContaining({ source: { name: 'leads_by_day', dataset: 'leads_by_day' }, html: '<pt-kpi label="Key figure" data="leads_by_day" value="sales"></pt-kpi>' }));
  });

  it('adds a component that reads no data (an image) as it is, without asking for data, even on a page with none', async () => {
    const image = {
      tag: 'pt-image',
      title: 'Image',
      description: 'A logo, a photo or a diagram.',
      attributes: { src: { type: 'asset', description: '' }, alt: { type: 'string', required: true, description: '' } },
      example: '<pt-image src="0123456789abcdef" alt="Company logo"></pt-image>',
      sample: {},
    };
    vi.spyOn(api, 'componentExamples').mockResolvedValue({ components: [...specs, image] as never });
    vi.spyOn(api, 'teamData').mockResolvedValue(team([]) as never);
    const get = vi.spyOn(datasets, 'get');
    const props = open({ start: 'pt-image' });
    const dialog = await screen.findByRole('dialog', { name: 'Components' });
    expect(await within(dialog).findByRole('heading', { name: t('lib.group.media') })).toBeTruthy();
    await screen.findByRole('textbox', { name: t('lib.name') });
    expect(screen.queryByRole('combobox', { name: t('lib.data') })).toBeNull();
    expect(screen.queryByText(t('lib.noData'))).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: t('lib.add') }));
    expect(props.onInsert).toHaveBeenCalledWith({ block: 'Image', width: expect.any(String), html: '<pt-image alt="Image"></pt-image>' });
    expect(get).not.toHaveBeenCalled();
  });
});
