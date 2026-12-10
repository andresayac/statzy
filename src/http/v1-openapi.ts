/** The read API (/api/v1, http/v1.ts) described as OpenAPI 3.1: what tools that generate a client read. */
export function openApi(publicUrl: string) {
  const error = { $ref: '#/components/responses/Error' };
  const name = (what: string) => ({ name: 'name', in: 'path', required: true, description: `The ${what}'s name.`, schema: { type: 'string' } });
  const filters = {
    name: 'filters',
    in: 'query',
    required: false,
    description:
      'The dashboard’s filters, each by its name as its address writes it: period=last_7_days, period=custom&period.from=2026-11-01&period.to=2026-11-30, brand=A&brand=B, q=text, amount.from=10. Left out: the defaults.',
    style: 'form',
    explode: true,
    schema: { type: 'object', additionalProperties: { type: 'string' } },
  };
  const tab = { name: 'tab', in: 'query', required: false, description: 'With tabs, the one whose data is read. Default: the first.', schema: { type: 'string' } };
  return {
    openapi: '3.1.0',
    info: {
      title: 'Statzy read API',
      version: '1',
      description:
        'Rows of datasets and dashboards for scripts, spreadsheets and automation tools, with the permissions and rules of the web app. Make a token for it in Connect › API and send it as Authorization: Bearer <token>. Every call answers as the token’s person in the token’s team; at most 120 calls a minute.',
    },
    servers: [{ url: `${publicUrl}/api/v1` }],
    security: [{ token: [] }],
    components: {
      securitySchemes: { token: { type: 'http', scheme: 'bearer', description: 'A personal token made for the API (pt_…).' } },
      responses: {
        Error: {
          description: 'What went wrong, in words, and a code to act on.',
          content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string' }, code: { type: 'string' } }, required: ['error'] } } },
        },
      },
      schemas: {
        Column: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string' } }, required: ['name', 'type'] },
      },
    },
    paths: {
      '/datasets': {
        get: {
          summary: 'The team’s datasets: their parameters and columns.',
          responses: { '200': { description: 'The datasets.' }, '401': error, '429': error },
        },
      },
      '/datasets/{name}/rows': {
        get: {
          summary: 'A dataset’s rows, up to 5,000, from the same results the dashboards read (kept a few minutes).',
          parameters: [
            name('dataset'),
            { name: 'format', in: 'query', required: false, description: 'json (default), csv, or a format a plugin adds (xlsx).', schema: { type: 'string' } },
            {
              name: 'parameters',
              in: 'query',
              required: false,
              description: 'The dataset’s parameters by name; a list repeats its name (brand=A&brand=B). Left out: their defaults.',
              style: 'form',
              explode: true,
              schema: { type: 'object', additionalProperties: { type: 'string' } },
            },
          ],
          responses: {
            '200': {
              description: 'The rows. Cut at 5,000: truncated is true (and x-truncated: 1 in a file).',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      dataset: { type: 'string' },
                      columns: { type: 'array', items: { $ref: '#/components/schemas/Column' } },
                      rows: { type: 'array', items: { type: 'array', items: {} } },
                      truncated: { type: 'boolean' },
                      loaded_at: { type: 'string', format: 'date-time' },
                    },
                  },
                },
                'text/csv': { schema: { type: 'string' } },
              },
            },
            '400': error,
            '401': error,
            '404': error,
            '429': error,
          },
        },
      },
      '/dashboards': {
        get: { summary: 'The dashboards the token’s person sees.', responses: { '200': { description: 'The dashboards.' }, '401': error, '429': error } },
      },
      '/dashboards/{name}/data': {
        get: {
          summary: 'A dashboard’s data as its page reads it (the published version when there is one): each data source’s rows, with the filters given.',
          parameters: [name('dashboard'), tab, filters],
          responses: { '200': { description: 'The filters as resolved, and each source’s columns and rows (or its error).' }, '401': error, '404': error, '429': error },
        },
      },
      '/dashboards/{name}/pdf': {
        get: {
          summary: 'A dashboard as a PDF, as the server draws it, with the filters given.',
          parameters: [name('dashboard'), tab, filters],
          responses: { '200': { description: 'The PDF.', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } }, '401': error, '404': error, '429': error, '503': error },
        },
      },
      '/dashboards/{name}/refresh': {
        post: {
          summary: 'Reads a dashboard’s data again now, skipping the kept results: what its page and the next calls show.',
          parameters: [name('dashboard'), tab, filters],
          responses: { '200': { description: 'When the data was read, and the sources that failed.' }, '401': error, '404': error, '429': error },
        },
      },
    },
  };
}
