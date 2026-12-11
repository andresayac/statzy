import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DatasetDetail, TeamData } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { DatasetEditor } from '../../web/src/pages/DatasetEditor';
import { formatDay } from '../../web/src/ui';
import { Fail, fakeServer } from './fake-server';

/** A dataset written and fixed by hand: run to see its first rows, compared with what was saved, saved as a new version. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const team = (over: Partial<TeamData> = {}): TeamData => ({
  connections: [
    { name: 'replica', kind: 'clickhouse', databases: ['sales'] },
    { name: 'files', kind: 'files', databases: [] },
  ],
  datasets: [],
  can_manage: false,
  can_edit: true,
  team: 'demo/spain',
  ...over,
});

const SQL = 'SELECT campaign, count() AS sales\nFROM orders\nWHERE day >= {from:Date}\nGROUP BY campaign';

const detail = (over: Partial<DatasetDetail> = {}): DatasetDetail => ({
  name: 'sales_by_campaign',
  certified: true,
  certified_by: 'Ana',
  certified_at: '2026-12-01T10:00:00Z',
  description: 'Sales per campaign since a date.',
  connection: 'replica',
  parameters: [{ name: 'from', type: 'date', default: '2026-11-01' }],
  columns: [
    { name: 'campaign', type: 'String' },
    { name: 'sales', type: 'UInt64' },
  ],
  sql: SQL,
  version: 3,
  updated_at: '2026-12-09T10:00:00Z',
  used_by: [{ name: 'sales', title: 'Sales' }],
  can_edit: true,
  ...over,
});

describe('the dataset editor', () => {
  it('runs a changed query with its parameters, shows what changed, and saves a new version', async () => {
    const server = fakeServer({
      'GET /api/data': () => team(),
      'GET /api/datasets/sales_by_campaign': () => detail(),
      'POST /api/datasets/preview': () => ({ columns: [{ name: 'campaign', type: 'String' }, { name: 'sales', type: 'UInt64' }], rows: [['Home', 12], ['Mobile', 7]], row_count: 2, truncated: false, elapsed_ms: 41 }),
      'PUT /api/datasets/sales_by_campaign': () => ({ name: 'sales_by_campaign', status: 'updated', version: 4, certified: false, connection: 'replica', columns: [], preview_rows: [], note: 'Changing its query removed the certification.' }),
    });
    render(<DatasetEditor name="sales_by_campaign" />);
    const sql = await screen.findByRole('textbox', { name: t('dsEditor.sql') });
    expect(screen.getByText('Sales')).toBeTruthy();
    // Nothing changed yet: nothing to save.
    expect((screen.getByRole('button', { name: t('dsEditor.save.version') }) as HTMLButtonElement).disabled).toBe(true);

    const user = userEvent.setup();
    await user.clear(sql);
    await user.type(sql, 'SELECT campaign, sum(amount) AS sales{enter}FROM orders{enter}GROUP BY campaign');
    // A certified dataset loses its certification with a new query: it says so before saving.
    expect(screen.getByText(t('dsEditor.warnCertified'))).toBeTruthy();
    const changes = screen.getByRole('region', { name: t('dsEditor.changes') });
    expect(within(changes).getByText('+ SELECT campaign, sum(amount) AS sales')).toBeTruthy();
    expect(within(changes).getByText('- WHERE day >= {from:Date}')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: t('dsEditor.run') }));
    expect(await screen.findByText('Mobile')).toBeTruthy();
    const preview = server.requests.find((r) => r.path === '/api/datasets/preview')!;
    expect(preview.body).toMatchObject({ connection: 'replica', params: { from: '2026-11-01' }, max_rows: 100 });

    await user.click(screen.getByRole('button', { name: t('dsEditor.save.version') }));
    expect(await screen.findByText(`${t('dsEditor.saved.updated', { n: 4 })} Changing its query removed the certification.`)).toBeTruthy();
    const saved = server.requests.find((r) => r.method === 'PUT')!;
    expect(saved.body).toEqual({
      description: 'Sales per campaign since a date.',
      sql: 'SELECT campaign, sum(amount) AS sales\nFROM orders\nGROUP BY campaign',
      parameters: [{ name: 'from', type: 'date', default: '2026-11-01' }],
      connection: 'replica',
    });
  });

  it('shows the error of a query as it came, with a way to ask the assistant to fix it', async () => {
    fakeServer({
      'GET /api/data': () => team(),
      'GET /api/datasets/sales_by_campaign': () => detail({ certified: false }),
      'POST /api/datasets/preview': () => new Fail(400, 'Unknown column amount in orders.'),
    });
    render(<DatasetEditor name="sales_by_campaign" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: t('dsEditor.run') }));
    expect(await screen.findByText('Unknown column amount in orders.')).toBeTruthy();
    const ask = screen.getByRole('link', { name: t('dsEditor.askAssistant') });
    const q = new URL(ask.getAttribute('href')!, 'http://localhost').searchParams.get('q')!;
    expect(q).toContain('sales_by_campaign');
    expect(q).toContain('Unknown column amount in orders.');
    expect(q).toContain('GROUP BY campaign');
  });

  it('writes a new dataset with typed parameters', async () => {
    const server = fakeServer({
      'GET /api/data': () => team(),
      'PUT /api/datasets/top_campaigns': () => ({ name: 'top_campaigns', status: 'created', version: 1, certified: false, connection: 'replica', columns: [], preview_rows: [] }),
    });
    render(<DatasetEditor name={null} />);
    const user = userEvent.setup();
    const save = await screen.findByRole('button', { name: t('dsEditor.save.new') });
    await user.type(screen.getByRole('textbox', { name: t('dsEditor.name') }), 'Top-Campaigns');
    await user.type(screen.getByRole('textbox', { name: t('dsEditor.sql') }), 'SELECT 1 LIMIT {{top:UInt32}');
    // Not a dataset's name yet.
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.clear(screen.getByRole('textbox', { name: t('dsEditor.name') }));
    await user.type(screen.getByRole('textbox', { name: t('dsEditor.name') }), 'top_campaigns');
    await user.click(screen.getByRole('button', { name: t('dsEditor.param.add') }));
    await user.type(screen.getByRole('textbox', { name: `${t('dsEditor.param.name')} 1` }), 'top');
    await user.selectOptions(screen.getByRole('combobox', { name: `${t('dsEditor.param.type')} 1` }), 'int');
    await user.type(screen.getByRole('textbox', { name: `${t('dsEditor.param.default')} 1` }), '10');
    await user.click(save);
    await waitFor(() => expect(server.requests.some((r) => r.method === 'PUT')).toBe(true));
    expect(server.requests.find((r) => r.method === 'PUT')!.body).toMatchObject({ connection: 'replica', parameters: [{ name: 'top', type: 'int', default: 10 }], create: true });
  });

  it('keeps every digit of an integer default past 2^53', async () => {
    const server = fakeServer({
      'GET /api/data': () => team(),
      'PUT /api/datasets/big_ids': () => ({ name: 'big_ids', status: 'created', version: 1, certified: false, connection: 'replica', columns: [], preview_rows: [] }),
    });
    render(<DatasetEditor name={null} />);
    const user = userEvent.setup();
    const save = await screen.findByRole('button', { name: t('dsEditor.save.new') });
    await user.type(screen.getByRole('textbox', { name: t('dsEditor.name') }), 'big_ids');
    await user.type(screen.getByRole('textbox', { name: t('dsEditor.sql') }), 'SELECT {{id:UInt64}, {{ids:Array(UInt64)}');
    await user.click(screen.getByRole('button', { name: t('dsEditor.param.add') }));
    await user.type(screen.getByRole('textbox', { name: `${t('dsEditor.param.name')} 1` }), 'id');
    await user.selectOptions(screen.getByRole('combobox', { name: `${t('dsEditor.param.type')} 1` }), 'int');
    await user.type(screen.getByRole('textbox', { name: `${t('dsEditor.param.default')} 1` }), '9007199254740993');
    await user.click(screen.getByRole('button', { name: t('dsEditor.param.add') }));
    await user.type(screen.getByRole('textbox', { name: `${t('dsEditor.param.name')} 2` }), 'ids');
    await user.selectOptions(screen.getByRole('combobox', { name: `${t('dsEditor.param.type')} 2` }), 'int[]');
    await user.type(screen.getByRole('textbox', { name: `${t('dsEditor.param.default')} 2` }), '1, 18446744073709551615');
    await user.click(save);
    await waitFor(() => expect(server.requests.some((r) => r.method === 'PUT')).toBe(true));
    expect(server.requests.find((r) => r.method === 'PUT')!.body).toMatchObject({
      parameters: [
        { name: 'id', type: 'int', default: '9007199254740993' },
        { name: 'ids', type: 'int[]', default: [1, '18446744073709551615'] },
      ],
    });
  });

  it('refuses a new dataset with the name of one the team has, pointing to it', async () => {
    fakeServer({ 'GET /api/data': () => team({ datasets: [{ name: 'sales_by_campaign', certified: true, description: '', connection: 'replica', parameters: [] }] }) });
    render(<DatasetEditor name={null} />);
    const user = userEvent.setup();
    const save = await screen.findByRole('button', { name: t('dsEditor.save.new') });
    await user.type(screen.getByRole('textbox', { name: t('dsEditor.name') }), 'sales_by_campaign');
    await user.type(screen.getByRole('textbox', { name: t('dsEditor.sql') }), 'SELECT 1');
    expect(screen.getByRole('alert').textContent).toContain(t('dsEditor.nameTaken', { name: 'sales_by_campaign' }));
    expect(screen.getByRole('link', { name: t('dsEditor.openTaken') }).getAttribute('href')).toBe('/data/dataset/sales_by_campaign');
    expect((save as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves the parameters it did not touch as they were: an empty list stays empty, a missing description missing', async () => {
    const parameters = [
      { name: 'channels', type: 'string[]' as const, default: [], description: 'Channels to keep; none keeps all.' },
      { name: 'from', type: 'date' as const, default: '2026-11-01', required: true },
      { name: 'note', type: 'string' as const, default: '' },
    ];
    const server = fakeServer({
      'GET /api/data': () => team(),
      'GET /api/datasets/sales_by_campaign': () => detail({ parameters }),
      'PUT /api/datasets/sales_by_campaign': () => ({ name: 'sales_by_campaign', status: 'updated', version: 3, certified: true, connection: 'replica', columns: [], preview_rows: [] }),
    });
    render(<DatasetEditor name="sales_by_campaign" />);
    const user = userEvent.setup();
    const description = await screen.findByRole('textbox', { name: t('dsEditor.description') });
    await user.clear(description);
    await user.type(description, 'Sales per campaign, by channel.');
    await user.click(screen.getByRole('button', { name: t('dsEditor.save.version') }));
    await waitFor(() => expect(server.requests.some((r) => r.method === 'PUT')).toBe(true));
    expect((server.requests.find((r) => r.method === 'PUT')!.body as { parameters: unknown }).parameters).toEqual(parameters);
  });

  it('keeps what each column means: notes written here, and the assistant’s suggestions used or dropped', async () => {
    const server = fakeServer({
      'GET /api/data': () => team(),
      'GET /api/datasets/sales_by_campaign': () =>
        detail({
          columns: [
            { name: 'campaign', type: 'String', note: 'The ad platform’s name.' },
            { name: 'sales', type: 'UInt64' },
          ],
          suggested_notes: { sales: 'Paid orders, returns left out.', campaign: 'Campaign.' },
        }),
      'PUT /api/datasets/sales_by_campaign/notes': () => ({ name: 'sales_by_campaign', column_notes: {}, suggested_notes: {} }),
    });
    render(<DatasetEditor name="sales_by_campaign" />);
    const section = await screen.findByRole('region', { name: t('dsEditor.notes.title') });
    const campaign = within(section).getByRole('textbox', { name: /campaign/ }) as HTMLInputElement;
    const sales = within(section).getByRole('textbox', { name: /sales/ }) as HTMLInputElement;
    expect(campaign.value).toBe('The ad platform’s name.');
    expect(sales.value).toBe('');
    expect(within(section).getByText(t('dsEditor.notes.suggested', { n: 2 }))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    // Use the one for sales; drop the one for campaign, which has its own.
    const [useCampaign, useSales] = within(section).getAllByRole('button', { name: t('dsEditor.notes.use') });
    expect(useCampaign).toBeTruthy();
    await user.click(useSales!);
    expect(sales.value).toBe('Paid orders, returns left out.');
    await user.click(within(section).getAllByRole('button', { name: t('dsEditor.notes.dismiss') })[0]!);
    await user.type(campaign, ' Lower case.');
    await user.click(within(section).getByRole('button', { name: t('dsEditor.notes.save') }));
    await waitFor(() =>
      expect(server.to('PUT /api/datasets/sales_by_campaign/notes')[0]!.body).toEqual({
        notes: { campaign: 'The ad platform’s name. Lower case.', sales: 'Paid orders, returns left out.' },
        dismiss: ['campaign'],
      }),
    );
  });

  it('checks how fresh its data is: a column of dates, within hours, and what the last check found', async () => {
    const server = fakeServer({
      'GET /api/data': () => team(),
      'GET /api/datasets/sales_by_campaign': () =>
        detail({
          columns: [
            { name: 'campaign', type: 'String' },
            { name: 'day', type: 'Date' },
            { name: 'sales', type: 'UInt64' },
          ],
        }),
      'PUT /api/datasets/sales_by_campaign/freshness': () => ({
        name: 'sales_by_campaign',
        freshness: { column: 'day', within_hours: 48, status: 'late', newest: '2026-12-01', rows: 7, checked_at: new Date().toISOString(), detail: null },
      }),
    });
    render(<DatasetEditor name="sales_by_campaign" />);
    const section = await screen.findByRole('region', { name: t('fresh.title') });
    expect(within(section).getByText(t('fresh.off'))).toBeTruthy();
    // Only its columns of dates or times are offered.
    const column = within(section).getByRole('combobox', { name: t('fresh.column') }) as HTMLSelectElement;
    expect([...column.options].map((o) => o.value)).toEqual(['day']);
    const user = userEvent.setup({ delay: null });
    await user.selectOptions(within(section).getByRole('combobox', { name: t('fresh.within') }), '48');
    await user.click(within(section).getByRole('button', { name: t('fresh.start') }));
    await waitFor(() => expect(server.to('PUT /api/datasets/sales_by_campaign/freshness')[0]!.body).toEqual({ freshness: { column: 'day', within_hours: 48 } }));
    await waitFor(() => expect(within(section).getByRole('status').textContent).toContain(t('fresh.late', { newest: formatDay('2026-12-01'), hours: 48 })));
    expect(within(section).getByRole('button', { name: t('fresh.checkNow') })).toBeTruthy();
  });

  it('says whether it still gives the columns it was saved with, and checks them now', async () => {
    const server = fakeServer({
      'GET /api/data': () => team(),
      'GET /api/datasets/sales_by_campaign': () =>
        detail({
          schema: {
            status: 'changed',
            checked_at: new Date().toISOString(),
            missing: ['campaign'],
            changed: [{ name: 'sales', was: 'UInt64', now: 'Float64' }],
            added: [{ name: 'campaign_name', type: 'String' }],
            detail: null,
          },
        }),
      'POST /api/datasets/sales_by_campaign/schema/check': () => ({ schema: { status: 'ok', checked_at: new Date().toISOString(), missing: [], changed: [], added: [], detail: null } }),
    });
    render(<DatasetEditor name="sales_by_campaign" />);
    const section = await screen.findByRole('region', { name: t('schema.title') });
    expect(within(section).getByRole('status').textContent).toContain(t('schema.changed'));
    expect(within(section).getByText(t('schema.missing', { columns: 'campaign' }))).toBeTruthy();
    expect(within(section).getByText(t('schema.typeChanged', { column: 'sales', was: 'UInt64', now: 'Float64' }))).toBeTruthy();
    expect(within(section).getByText(t('schema.added', { columns: 'campaign_name' }))).toBeTruthy();
    expect(within(section).getByText(t('schema.fix'))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(within(section).getByRole('button', { name: t('fresh.checkNow') }));
    await waitFor(() => expect(server.to('POST /api/datasets/sales_by_campaign/schema/check')).toHaveLength(1));
    await waitFor(() => expect(within(section).getByRole('status').textContent).toContain(t('schema.ok')));
    expect(within(section).queryByText(t('schema.missing', { columns: 'campaign' }))).toBeNull();
  });

  it('lets a viewer read a dataset, without trying or saving it', async () => {
    fakeServer({
      'GET /api/data': () => team({ can_edit: false }),
      'GET /api/datasets/sales_by_campaign': () => detail({ can_edit: false }),
    });
    render(<DatasetEditor name="sales_by_campaign" />);
    expect(await screen.findByText(t('dsEditor.readOnly'))).toBeTruthy();
    expect((screen.getByRole('textbox', { name: t('dsEditor.sql') }) as HTMLTextAreaElement).readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: t('dsEditor.run') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('dsEditor.save.version') })).toBeNull();
  });
});
