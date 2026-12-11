import { MarkupTooDeep, parseMarkup } from '../markup.js';
import { MAX_ASSUMPTIONS } from '../shared/limits.js';
import { isComment, isTag, isText, type ChildNode, type Element } from 'domhandler';
import { z } from 'zod';
import { ParamValue, coerceValue, type ParamDef } from '../params.js';
import { GENERIC_COMPONENT_ATTRIBUTES, type ComponentSpec } from '../plugins.js';
import { PLATFORM_SYSTEM } from '../shared/design.js';
import {
  ACCENT_NAMES,
  BINDING,
  COMPARISONS,
  isCurrency,
  DATE_PRESETS,
  DENSITIES,
  PAGE_WIDTHS,
  PAGE_FORMATS,
  DATE_RANGE_FIELDS,
  EACH,
  FORMATS,
  IDENT,
  isReservedQueryName,
  RESERVED_QUERY_NAMES,
  WIDTHS,
  checkStyle,
  parseBinding,
  parseFormatSpec,
  parseCondition,
  exprRefs,
} from '../shared/template.js';
import { ALLOWED_TAGS } from '../shared/blocks.js';
import { linkHost, MAX_LINK } from '../shared/links.js';
import { ASSET_ID } from '../shared/assets.js';
import { listItems, SYNTAX_RULES, type AttributeSyntax } from '../shared/attribute-syntax.js';

/** Data sources and detail lists a page may declare, each. */
export const MAX_SOURCES = 30;
/** Elements may sit this many levels deep inside a block at most. */
export const MAX_DEPTH = 100;
/** Longest name of a data source, detail list, filter or tab. */
const NAME = z.string().max(60);
const atMost = (n: number, what: string) => [(r: Record<string, unknown>) => Object.keys(r).length <= n, `At most ${n} ${what}.`] as const;

/** A dashboard is a live page: a few declarations plus HTML organised in blocks. */
export const DashboardDocSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(2000).optional(),
  filters: z
    .array(
      z.discriminatedUnion('type', [
        z.object({
          name: NAME,
          type: z.literal('date_range'),
          label: z.string().max(60).optional(),
          // Not custom: a custom range needs dates the page cannot give.
          default: z.enum(DATE_PRESETS).exclude(['custom']).optional(),
          compare: z.enum(COMPARISONS).optional().describe('Which period previous_from / previous_to give. Default: weekday.'),
          tabs: z.array(NAME).max(8).optional().describe('Tabs that show this filter. Default: all.'),
        }),
        z.object({
          name: NAME,
          type: z.literal('list'),
          label: z.string().max(60).optional(),
          tabs: z.array(NAME).max(8).optional().describe('Tabs that show this filter. Default: all.'),
          options: z.object({
            data: NAME.describe('Data source whose rows are the choices. It may read other filters: its choices then follow them.'),
            column: z.string().max(200).describe('Column with the value of each choice.'),
            count: z.string().max(200).optional().describe('Column with a number shown next to each choice.'),
          }),
          multiple: z.boolean().optional().describe('false: one choice at a time (a team, a month), picking another replaces it. Default: several at once.'),
          default: z
            .array(z.string().min(1).max(200))
            .max(50)
            .optional()
            .describe('Choices picked when the page opens, such as ["Acme"]. Without it the page opens on all; with it, all is still one click away.'),
        }),
        z.object({
          name: NAME,
          type: z.literal('search'),
          label: z.string().max(60).optional(),
          placeholder: z.string().max(80).optional().describe('Hint inside the empty box, e.g. "Name or order number".'),
          tabs: z.array(NAME).max(8).optional().describe('Tabs that show this filter. Default: all.'),
        }),
        z.object({
          name: NAME,
          type: z.literal('number_range'),
          label: z.string().max(60).optional(),
          min: z.number().finite().optional().describe('Lowest value people may type; also the hint in the empty "from" box.'),
          max: z.number().finite().optional().describe('Highest value people may type; also the hint in the empty "to" box.'),
          step: z.number().finite().positive().optional(),
          unit: z.string().max(12).optional().describe('Written after the boxes, e.g. "€" or "min".'),
          tabs: z.array(NAME).max(8).optional().describe('Tabs that show this filter. Default: all.'),
        }),
        z.object({
          name: NAME,
          type: z.literal('parameter'),
          label: z.string().max(60).optional(),
          default: z.number().finite().describe('The value the page opens with.'),
          min: z.number().finite().optional(),
          max: z.number().finite().optional().describe('With min, the filter bar shows a slider.'),
          step: z.number().finite().positive().optional().describe('How much each step of the slider moves it. Default: 1.'),
          unit: z.string().max(12).optional().describe('Written after the number in the filter bar, e.g. "%" or "agents".'),
          tabs: z.array(NAME).max(8).optional().describe('Tabs that show this filter. Default: all.'),
        }),
      ]),
    )
    .max(10)
    .optional(),
  tabs: z
    .array(z.object({ id: NAME, label: z.string().trim().min(1).max(40) }))
    .max(8)
    .optional()
    .describe('Tabs of the page. Each block says its tab with data-tab; only the active tab is drawn and loaded.'),
  data: z
    .record(
      NAME,
      z.object({
        dataset: z.string().max(64),
        label: z.string().max(80).optional().describe('Name people see when downloading this data.'),
        params: z.record(z.string().max(64), ParamValue).optional(),
      }),
    )
    .refine(...atMost(MAX_SOURCES, 'data sources'))
    .optional(),
  drill: z
    .record(
      NAME,
      z.object({
        dataset: z.string().max(64),
        label: z.string().max(80).optional(),
        params: z.record(z.string().max(64), ParamValue).optional(),
        inputs: z.array(z.string().max(64)).max(12).describe('Dataset parameters that a click on the page fills in.'),
        headers: z.record(z.string().max(200), z.string().max(60)).optional().describe('Column titles people see, by column name.'),
      }),
    )
    .refine(...atMost(MAX_SOURCES, 'detail lists'))
    .optional()
    .describe('Detail lists that open when someone clicks a figure.'),
  edits: z
    .record(
      NAME,
      z.object({
        table: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/).describe("A table of the team's imported files (Data › Files), such as schedules."),
        key: z.array(z.string().min(1).max(200)).min(1).max(4).describe('The columns that name a row, such as ["ext"].'),
        columns: z.array(z.string().min(1).max(200)).min(1).max(20).describe('The columns people may change, such as ["entrada", "salida"].'),
        label: z.string().max(80).optional(),
      }),
    )
    .refine(...atMost(10, 'editable tables'))
    .optional()
    .describe("Tables of the team's files that people may change from the page: a pt-table names one with edit=\"name\"."),
  look: z
    .object({
      format: z
        .enum(PAGE_FORMATS)
        .optional()
        .describe(
          'panel (default): figures and charts in a grid. report: a visual analysis, a narrated document in one column. story: a scrolling story, a chapter per block that comes in as people scroll. short: an animated summary, a scene per block, played one after another.',
        ),
      accent: z.enum(ACCENT_NAMES).optional().describe(`Accent color. Default: emerald.`),
      density: z.enum(DENSITIES).optional().describe('comfortable (default) or compact: less space between and inside blocks.'),
      width: z.enum(PAGE_WIDTHS).optional().describe('full (default): as wide as the window. fixed: at most 1440 px, centred. Set it only when the person asks.'),
      design: z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'A design system id: lowercase letters, digits and hyphens.')
        .optional()
        .describe(`Design system of the organization, by id ("${PLATFORM_SYSTEM}": the platform's own look). Leave it out: the team's default. Set it only when the person asks.`),
    })
    .optional()
    .describe('How the page looks. Changing it never changes the content.'),
  currency: z
    .string()
    .refine(isCurrency, 'Use an ISO 4217 currency code, such as EUR, USD, COP or MXN.')
    .optional()
    .describe("Currency of the money and money0 formats. Default: the team's."),
  assumptions: z
    .array(z.string().trim().min(1).max(300))
    .max(MAX_ASSUMPTIONS)
    .optional()
    .describe('What the author assumed and someone should check before publishing. Shown to editors next to the draft.'),
  html: z.string().max(200_000),
  page: z
    .object({ bundle: z.string().uuid() })
    .optional()
    .describe('A page made outside the platform draws this dashboard instead of html blocks: its files, uploaded with save_page or in the web app. html is then empty.'),
});
export type DashboardDoc = z.infer<typeof DashboardDocSchema>;

export interface DatasetInfo {
  columns: { name: string; type: string }[];
  parameters: ParamDef[];
}

export interface ValidationContext {
  datasets: Map<string, DatasetInfo>;
  components: Map<string, ComponentSpec>;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  blocks: string[];
  doc?: DashboardDoc;
}

export const ALLOWED_TAG_LIST = [...ALLOWED_TAGS];
const NOT_YET: Record<string, string> = {
  img: 'Images are not supported yet.',
  svg: 'Draw charts with components (list_components), not inline SVG.',
  script: 'Pages cannot contain code. Use components for interactive parts.',
  style: 'Use the style attribute and the theme classes; <style> elements are not allowed.',
};
const TEMPLATE_ATTRIBUTES = new Set(['data-each', 'data-if', 'data-when', 'data-when-style', 'data-if-off', 'data-when-off']);
/** How long a block's description may be: a sentence or two, read from the ⓘ on the block. */
export const MAX_BLOCK_DESCRIPTION = 300;
const FILTER_FIELDS = new Set<string>([...DATE_RANGE_FIELDS, 'preset']);
/** A dataset parameter bound to a filter: {{filters.NAME}} or {{filters.NAME.from|to|previous_from|previous_to}}. */
export const PARAM_FILTER_REF = /^\{\{\s*filters\.([A-Za-z_]\w*)(?:\.(from|to|previous_from|previous_to))?\s*\}\}$/;
const CLASS_VALUE = /^[A-Za-z0-9_\- ]{0,200}$/;
const MAX_ERRORS = 40;
/** The longest text attribute of a component: headers and formats of a wide table fit. */
export const MAX_STRING_ATTRIBUTE = 4000;

/** A value from the page, short enough to quote in a message. */
function q(value: string): string {
  return value.length > 80 ? `${value.slice(0, 77)}…` : value;
}

/** A message with the long values it quotes shortened. */
function clipIn(message: string, ...values: string[]): string {
  let out = message;
  for (const v of values) if (v.length > 80) out = out.split(v).join(q(v));
  return out;
}

/** Names of data sources, detail lists, filters, tabs and loop variables. */
function validName(name: string): boolean {
  // __proto__ would change the objects these names index instead of adding to them.
  return IDENT.test(name) && name !== '__proto__';
}

interface Scope {
  /** loop variable -> data source */
  vars: Map<string, string>;
}

class Checker {
  readonly errors: string[] = [];
  readonly warnings: string[] = [];
  readonly blocks: string[] = [];
  readonly sources = new Map<string, string[]>();
  readonly filters = new Map<string, FilterKind>();
  /** drill name -> the inputs a click may set */
  readonly drills = new Map<string, string[]>();
  /** edit name -> the key columns and the columns it changes */
  readonly edits = new Map<string, { key: string[]; columns: string[] }>();
  readonly tabs = new Set<string>();
  /** Data sources the checked blocks read: every reference, loop and component attribute that names one. */
  readonly used = new Set<string>();
  /** Blocks already told that they nest too deep. */
  readonly #tooDeep = new Set<string>();
  /** Every component of the page, with the block it sits in, to find figures said twice. */
  readonly placed: Placed[] = [];
  /** The block being walked: its name, tab and place in the page. */
  #current: Omit<Placed, 'tag' | 'label' | 'data'> = { block: '', tab: undefined, index: -1 };

  constructor(
    readonly ctx: ValidationContext,
    /** The page, to tell how special markup was written. */
    readonly html: string,
  ) {}

  error(where: string, message: string) {
    if (this.errors.length < MAX_ERRORS) this.errors.push(where ? `${where}: ${message}` : message);
  }

  /** A reference such as sales.total, r.campaign or filters.period.from. */
  checkPath(path: string[], scope: Scope, where: string, opts: { aggregate?: boolean } = {}) {
    const [head, ...rest] = path;
    if (!head) return;
    if (head === 'filters') {
      const [filter, field] = rest;
      if (!filter || !this.filters.has(filter)) {
        this.error(where, `"filters.${q(filter ?? '')}" is not a declared filter. Declared: ${[...this.filters.keys()].join(', ') || 'none'}.`);
      } else if (this.filters.get(filter) === 'parameter') {
        // A number the viewer sets: read whole, in text or in a calculation.
        if (rest.length !== 1) this.error(where, `"filters.${filter}" is a parameter, a number: write {{filters.${filter}}}.`);
      } else if (this.filters.get(filter) === 'number_range') {
        if ((field !== 'from' && field !== 'to') || rest.length !== 2) this.error(where, `Use filters.${filter}.from or filters.${filter}.to (empty when that end is open).`);
      } else if (this.filters.get(filter) === 'list' || this.filters.get(filter) === 'search') {
        this.error(where, `"filters.${filter}" is a ${this.filters.get(filter)} filter: its value feeds dataset parameters and cannot be shown with a binding.`);
      } else if (!field || !FILTER_FIELDS.has(field) || rest.length !== 2) {
        this.error(where, `Use filters.${filter}.from, .to, .previous_from, .previous_to or .preset.`);
      }
      if (opts.aggregate) this.error(where, 'Aggregates apply to data sources, not to filters.');
      return;
    }
    const loopSource = scope.vars.get(head);
    const source = loopSource ?? (this.sources.has(head) ? head : undefined);
    if (!source) {
      const names = [...this.sources.keys(), ...scope.vars.keys()];
      this.error(where, `"${q(head)}" is not a data source or loop variable here. Available: ${names.join(', ') || 'none (declare data sources in "data")'}.`);
      return;
    }
    this.used.add(source);
    if (rest.length !== 1) {
      this.error(where, `Write ${q(head)}.column (one column name), not ${q(path.join('.'))}.`);
      return;
    }
    const columns = this.sources.get(source) ?? [];
    if (!columns.includes(rest[0]!)) {
      this.error(where, `Column "${q(rest[0]!)}" is not in data source "${source}". Columns: ${columns.join(', ')}.`);
    }
    if (opts.aggregate && loopSource) {
      this.error(where, `Aggregates work on a whole data source ({{${source}.${q(rest[0]!)}|sum}}), not on a loop variable.`);
    }
  }

  checkText(text: string, scope: Scope, where: string) {
    BINDING.lastIndex = 0;
    for (const m of text.matchAll(BINDING)) {
      const parsed = parseBinding(m[1] ?? '', m[2] ?? '');
      if (typeof parsed === 'string') {
        this.error(where, clipIn(parsed, m[1] ?? '', m[2] ?? ''));
        continue;
      }
      if (parsed.expr) {
        // A calculation: each figure it reads is checked as a binding of its own; filters are dates or texts, not
        // numbers, except a parameter (the number the viewer sets) and the ends of a number range.
        for (const ref of exprRefs(parsed.expr)) {
          const kind = ref.path[0] === 'filters' ? this.filters.get(ref.path[1] ?? '') : undefined;
          if (kind && kind !== 'parameter' && kind !== 'number_range') {
            this.error(where, `{{${q(m[1] ?? '')}}}: a calculation works with figures of the data; filters.${q(ref.path[1] ?? '')} is a date.`);
            continue;
          }
          this.checkPath(ref.path, scope, where, { aggregate: Boolean(ref.aggregate) });
        }
      } else this.checkPath(parsed.path, scope, where, { aggregate: Boolean(parsed.aggregate) });
      const cur = parsed.currency;
      if (cur && 'path' in cur) {
        if (cur.path.length !== 2 || cur.path[0] === 'filters') {
          this.error(where, `The currency of {{${q(m[1] ?? '')}|…}} must be a column: money:r.currency in a loop, money:source.currency outside one.`);
        } else this.checkPath(cur.path, scope, where);
      }
    }
    const leftover = text.replace(BINDING, '');
    if (leftover.includes('{{') || leftover.includes('}}')) {
      this.error(where, 'Unbalanced "{{" or "}}". Bindings look like {{source.column|format}}.');
    }
  }

  checkCondition(value: string, scope: Scope, where: string) {
    const cond = parseCondition(value);
    if (!cond) {
      this.error(where, `"${q(value)}" is not a valid condition. Write reference operator value, e.g. r.sales > 200 or r.status == 'won'.`);
      return;
    }
    this.checkPath(cond.left, scope, where);
    if (cond.right.kind === 'path') this.checkPath(cond.right.value, scope, where);
  }

  checkStyleAttr(value: string, scope: Scope, where: string) {
    for (const problem of checkStyle(value)) this.error(where, clipIn(problem, value));
    this.checkText(value, scope, where);
  }

  /**
   * Anything between elements other than text: comments stay, written as
   * <!-- … -->. Markup that a browser reads differently from this parser is
   * refused: <![CDATA[ (a comment here until "]]>", but one a browser ends at
   * the first ">", so what follows would be drawn) and other "<!" or "<?" markup.
   */
  checkMarkup(node: ChildNode, where: string) {
    if (isComment(node) && !node.data.startsWith('[CDATA[') && node.startIndex !== null && this.html.startsWith('<!--', node.startIndex)) return;
    this.error(where, 'Only <!-- comments --> may appear between elements. Remove "<![CDATA[", other "<!…>" and "<?…>" markup.');
  }

  checkGenericAttribute(name: string, value: string, el: Element, scope: Scope, where: string, isComponent: boolean): Scope {
    if (name.startsWith('on')) {
      this.error(where, `Event handlers such as ${q(name)} are not allowed.`);
      return scope;
    }
    if (name.startsWith('data-drill') && !isComponent) {
      this.checkDrillAttribute(name, value, el, scope, where);
      return scope;
    }
    if ((name === 'data-open-tab' || name.startsWith('data-filter-')) && !isComponent) {
      this.checkLinkAttribute(name, value, scope, where);
      return scope;
    }
    switch (name) {
      case 'class':
        if (!CLASS_VALUE.test(value)) this.error(where, 'Class names may only use letters, digits, hyphens and underscores.');
        return scope;
      case 'style':
        this.checkStyleAttr(value, scope, where);
        return scope;
      case 'title':
        if (isComponent) break;
        if (value.length > 300) this.error(where, 'The title attribute is too long.');
        this.checkText(value, scope, where);
        return scope;
      case 'open':
        if (isComponent || el.name !== 'details') break;
        if (value !== '' && value !== 'open') this.error(where, 'open takes no value: write <details open>.');
        return scope;
      case 'href': {
        if (isComponent || el.name !== 'a') break;
        // The site is fixed in the page; bindings may only fill in the rest ({{r.id}} in a path or a query).
        if (!linkHost(value)) {
          this.error(where, `href must start with https:// and a site written out, such as href="https://example.com/orders/{{r.id}}"; got "${q(value.slice(0, 80))}".`);
          return scope;
        }
        if (value.length > MAX_LINK) this.error(where, 'The link is too long.');
        this.checkText(value, scope, where);
        return scope;
      }
      case 'colspan':
      case 'rowspan':
        if (isComponent || (el.name !== 'td' && el.name !== 'th')) break;
        if (!/^[1-9]\d?$/.test(value)) this.error(where, `${name} must be a number from 1 to 99.`);
        return scope;
      // For screen readers: which cells a header heads, a name for a region, the language of a passage.
      case 'scope':
        if (isComponent || el.name !== 'th') break;
        if (!SCOPES.has(value)) this.error(where, `scope must be one of ${[...SCOPES].join(', ')}.`);
        return scope;
      case 'aria-label':
        if (isComponent) break;
        if (!value.trim() || value.length > 300) this.error(where, 'aria-label needs a short text, up to 300 characters.');
        this.checkText(value, scope, where);
        return scope;
      case 'lang':
        if (isComponent) break;
        if (!LANG.test(value)) this.error(where, `lang must be a language tag such as en or pt-BR; got "${q(value.slice(0, 40))}".`);
        return scope;
      case 'data-if':
        this.checkCondition(value, scope, where);
        return scope;
      // A rule a person switched off: kept whole, so it can be switched on again.
      case 'data-if-off':
        this.checkCondition(value, scope, where);
        if (el.attribs['data-if'] !== undefined) this.error(where, 'An element has data-if or data-if-off (a rule switched off), not both.');
        return scope;
      case 'data-when':
        if (isComponent) break;
        this.checkCondition(value, scope, where);
        if (el.attribs['data-when-style'] === undefined) this.error(where, 'data-when needs data-when-style with the style to apply.');
        return scope;
      case 'data-when-off':
        if (isComponent) break;
        this.checkCondition(value, scope, where);
        if (el.attribs['data-when-style'] === undefined) this.error(where, 'data-when-off needs data-when-style with the style to apply.');
        if (el.attribs['data-when'] !== undefined) this.error(where, 'An element has data-when or data-when-off (a rule switched off), not both.');
        return scope;
      case 'data-when-style':
        if (isComponent) break;
        this.checkStyleAttr(value, scope, where);
        if (el.attribs['data-when'] === undefined && el.attribs['data-when-off'] === undefined) this.error(where, 'data-when-style needs a data-when condition.');
        return scope;
      case 'data-each': {
        if (isComponent) break;
        const m = EACH.exec(value);
        if (!m) {
          this.error(where, `data-each must look like "r in source", got "${q(value)}".`);
          return scope;
        }
        const [, variable, source] = m as unknown as [string, string, string];
        if (!this.sources.has(source)) {
          this.error(where, `data-each loops over "${q(source)}", which is not a declared data source.`);
          return scope;
        }
        this.used.add(source);
        if (variable === 'filters' || this.sources.has(variable) || !validName(variable)) {
          this.error(where, `Name the loop variable differently from data sources and "filters" (e.g. r).`);
          return scope;
        }
        const vars = new Map(scope.vars);
        vars.set(variable, source);
        return { vars };
      }
    }
    const allowed = isComponent
      ? [...GENERIC_COMPONENT_ATTRIBUTES]
      : [
          'class',
          'style',
          'title',
          'aria-label',
          'lang',
          ...TEMPLATE_ATTRIBUTES,
          'data-drill',
          'data-drill-title',
          'data-drill-<input>',
          'data-filter-<filter>',
          'data-open-tab',
          ...(el.name === 'td' || el.name === 'th' ? ['colspan', 'rowspan'] : []),
          ...(el.name === 'th' ? ['scope'] : []),
          ...(el.name === 'details' ? ['open'] : []),
          ...(el.name === 'a' ? ['href'] : []),
        ];
    this.error(where, `The attribute "${q(name)}" is not allowed on <${q(el.name)}>. Allowed: ${allowed.join(', ')}.`);
    return scope;
  }

  /** data-filter-NAME="{{r.column}}" and data-open-tab="TAB": a click sets the page's filters and opens a tab. */
  checkLinkAttribute(name: string, value: string, scope: Scope, where: string) {
    if (name === 'data-open-tab') {
      if (!this.tabs.has(value)) {
        this.error(where, this.tabs.size ? `data-open-tab="${q(value)}" is not a declared tab. Tabs: ${[...this.tabs].join(', ')}.` : 'data-open-tab needs tabs declared in "tabs".');
      }
      return;
    }
    const filter = name.slice('data-filter-'.length);
    if (!this.filters.has(filter)) {
      const capital = withCapitals(filter, this.filters.keys());
      this.error(
        where,
        capital
          ? `${q(name)}: filter "${q(capital)}" has capitals, which an HTML attribute name cannot keep. Name it "${q(capital.toLowerCase())}" to set it from the page.`
          : `${q(name)}: "${q(filter)}" is not a declared filter. Declared: ${[...this.filters.keys()].join(', ') || 'none'}.`,
      );
      return;
    }
    if (value.length > 300) this.error(where, `${q(name)} is too long.`);
    this.checkText(value, scope, where);
  }

  /** data-drill="NAME" makes an element open a detail list; data-drill-INPUT="{{r.column}}" fills its inputs. */
  checkDrillAttribute(name: string, value: string, el: Element, scope: Scope, where: string) {
    const drill = el.attribs['data-drill'];
    if (name === 'data-drill') {
      if (!this.drills.has(value)) {
        this.error(where, `data-drill="${q(value)}" is not a declared detail list. Declared in "drill": ${[...this.drills.keys()].join(', ') || 'none'}.`);
      }
      return;
    }
    if (drill === undefined) {
      this.error(where, `${q(name)} needs data-drill on the same element.`);
      return;
    }
    if (value.length > 300) this.error(where, `${q(name)} is too long.`);
    this.checkText(value, scope, where);
    if (name === 'data-drill-title') return;
    const input = name.slice('data-drill-'.length);
    const inputs = this.drills.get(drill);
    if (inputs && !inputs.includes(input)) {
      const capital = withCapitals(input, inputs);
      this.error(
        where,
        capital
          ? `Input "${q(capital)}" of detail list "${q(drill)}" has capitals, which an HTML attribute name cannot keep. Name the dataset's parameter "${q(capital.toLowerCase())}" to fill it from the page.`
          : `"${q(input)}" is not an input of detail list "${q(drill)}". Its inputs: ${inputs.join(', ') || 'none'}.`,
      );
    }
  }

  /**
   * Dataset parameters given as values or bound to filters. A parameter
   * without a default must get a value here, or (in a detail list) from a
   * click: the dataset cannot run without it.
   */
  checkParams(where: string, dataset: string, ds: DatasetInfo, params: Record<string, unknown>, inputs: readonly string[] = []) {
    for (const [param, value] of Object.entries(params)) {
      const def = ds.parameters.find((p) => p.name === param);
      if (!def) {
        this.error(where, `Dataset "${q(dataset)}" has no parameter "${q(param)}". Parameters: ${ds.parameters.map((p) => p.name).join(', ') || 'none'}.`);
        continue;
      }
      if (typeof value === 'string' && value.includes('{{')) {
        const m = PARAM_FILTER_REF.exec(value);
        const filter = q(m?.[1] ?? '');
        const kind = m ? this.filters.get(m[1]!) : undefined;
        if (!m) this.error(where, `Parameter "${param}": bind a date range as "{{filters.NAME.from}}" / "{{filters.NAME.to}}" (or .previous_from / .previous_to), and a list or search filter as "{{filters.NAME}}".`);
        else if (!kind) this.error(where, `Parameter "${param}" uses filter "${filter}", which is not declared in "filters".`);
        else if (kind === 'number_range' && !m[2]) this.error(where, `Parameter "${param}": "${filter}" is a number range; use {{filters.${filter}.from}} or {{filters.${filter}.to}}.`);
        else if (kind === 'number_range' && (m[2] === 'previous_from' || m[2] === 'previous_to')) this.error(where, `Parameter "${param}": a number range has only .from and .to.`);
        else if (kind === 'number_range' && def.type !== 'int' && def.type !== 'float') this.error(where, `Parameter "${param}" is ${def.type}; a number range feeds int or float parameters.`);
        else if (kind === 'number_range' && def.default !== null && def.required !== false)
          this.error(
            where,
            `Parameter "${param}": an end of the range left open is null, so give it default null and read it as ({${param}:Nullable(Float64)} IS NULL OR amount >= {${param}:Nullable(Float64)}).`,
          );
        else if (kind === 'parameter')
          this.error(where, `Parameter "${param}": "${filter}" is a what-if parameter; it never reaches the data. Use it in the page's calculations, as {{source.column * filters.${filter}}}.`);
        else if (kind === 'date_range' && !m[2]) this.error(where, `Parameter "${param}": "${filter}" is a date range; use {{filters.${filter}.from}} or {{filters.${filter}.to}}.`);
        else if (kind === 'date_range' && def.type !== 'date' && def.type !== 'datetime') this.error(where, `Parameter "${param}" is ${def.type}; a date range filter can only feed date parameters.`);
        else if (kind === 'list' && m[2]) this.error(where, `Parameter "${param}": "${filter}" is a list filter; bind it as {{filters.${filter}}}.`);
        else if (kind === 'list' && def.type !== 'string[]') this.error(where, `Parameter "${param}" is ${def.type}; a list filter feeds string[] parameters (Array(String) in the SQL).`);
        else if (kind === 'search' && m[2]) this.error(where, `Parameter "${param}": "${filter}" is a search filter; bind it as {{filters.${filter}}}.`);
        else if (kind === 'search' && def.type !== 'string') this.error(where, `Parameter "${param}" is ${def.type}; a search filter feeds string parameters (String in the SQL), '' when nothing is searched.`);
        continue;
      }
      try {
        coerceValue(def, value);
      } catch (err) {
        this.error(where, clipIn(err instanceof Error ? err.message : String(err), JSON.stringify(value) ?? ''));
      }
    }
    for (const def of ds.parameters) {
      if (def.default !== undefined || def.required === false || Object.hasOwn(params, def.name) || inputs.includes(def.name)) continue;
      this.error(where, `Dataset "${q(dataset)}" needs parameter "${def.name}", which has no default: give it a value or bind it to a filter in params.`);
    }
  }

  /** A component's where: a condition on the columns of its data source. */
  checkRowFilter(label: string, value: string, source: string | undefined, where: string) {
    const cond = parseCondition(value);
    if (!cond) {
      this.error(where, `${label} is not a valid condition. Write column operator value, e.g. is_total == 0 or brand != ''.`);
      return;
    }
    const columns = source ? this.sources.get(source) : undefined;
    if (!columns) return;
    for (const ref of [cond.left, ...(cond.right.kind === 'path' ? [cond.right.value] : [])]) {
      if (ref.length !== 1 || !columns.includes(ref[0]!)) {
        this.error(where, `${label}: "${q(ref.join('.'))}" is not a column of data source "${source}". Columns: ${columns.join(', ')}.`);
      }
    }
  }

  /**
   * A string attribute written in a small language (a table's formats, lights…): each item
   * as the component reads it, and the columns it names in the data source. A value with a
   * {{binding}} is only known when the page draws, where the component checks it.
   */
  checkSyntax(label: string, value: string, syntax: AttributeSyntax, source: string | undefined, where: string) {
    if (value.includes('{{')) return;
    const rule = SYNTAX_RULES[syntax];
    const columns = source !== undefined ? this.sources.get(source) : undefined;
    for (const item of listItems(value)) {
      const named = rule.read(item);
      if (!named) {
        this.error(where, `${label}: "${q(item)}" is not written as this attribute needs. Write it like "${rule.example}".`);
        return;
      }
      const missing = columns ? named.find((c) => !columns.includes(c)) : undefined;
      if (missing !== undefined) {
        this.error(where, `${label}: "${q(missing)}" is not a column of data source "${q(source ?? '')}". Columns: ${columns!.join(', ')}.`);
        return;
      }
    }
  }

  checkComponent(el: Element, spec: ComponentSpec, scope: Scope, where: string) {
    const attrs = el.attribs;
    for (const [name, attr] of Object.entries(spec.attributes)) {
      if (attr.required && (attrs[name] === undefined || attrs[name] === '')) {
        this.error(where, `<${spec.tag}> needs the attribute ${name} (${attr.description})`);
      }
    }
    for (const [name, value] of Object.entries(attrs)) {
      // Only the component's own attributes: a name such as "constructor" is not one of them.
      const attr = Object.hasOwn(spec.attributes, name) ? spec.attributes[name] : undefined;
      if (!attr && name === 'where' && Object.values(spec.attributes).some((a) => a.type === 'data')) {
        // Any component that reads data takes only the rows that match: the frame filters them before it draws.
        this.checkRowFilter(`${spec.tag} where="${q(value)}"`, value, attrs['data'], where);
        continue;
      }
      if (!attr) {
        if (GENERIC_COMPONENT_ATTRIBUTES.has(name)) this.checkGenericAttribute(name, value, el, scope, where, true);
        else {
          this.error(
            where,
            `<${spec.tag}> has no attribute "${q(name)}". Its attributes: ${Object.keys(spec.attributes).join(', ')} (plus ${[...GENERIC_COMPONENT_ATTRIBUTES, ...(Object.values(spec.attributes).some((a) => a.type === 'data') ? ['where'] : [])].join(', ')}).`,
          );
        }
        continue;
      }
      const label = `${spec.tag} ${name}="${q(value)}"`;
      switch (attr.type) {
        case 'string':
          // Room for a wide table's headers and formats: a few thousand characters, as for 60 columns.
          if (value.length > MAX_STRING_ATTRIBUTE) this.error(where, `${label} is too long (at most ${MAX_STRING_ATTRIBUTE} characters).`);
          this.checkText(value, scope, where);
          if (attr.syntax) this.checkSyntax(label, value, attr.syntax, attrs[attr.of ?? 'data'], where);
          break;
        case 'number': {
          const n = Number(value);
          if (value.trim() === '' || !Number.isFinite(n)) this.error(where, `${label} must be a number.`);
          else if ((attr.min !== undefined && n < attr.min) || (attr.max !== undefined && n > attr.max)) {
            this.error(where, `${label} must be between ${attr.min ?? '-∞'} and ${attr.max ?? '∞'}.`);
          }
          break;
        }
        case 'boolean':
          if (!['', 'true', 'false'].includes(value)) this.error(where, `${label} must be true or false.`);
          break;
        case 'enum':
          if (!attr.values?.includes(value)) this.error(where, `${label} must be one of: ${attr.values?.join(', ')}.`);
          break;
        case 'format': {
          const spec = parseFormatSpec(value);
          if (!spec) {
            this.error(where, `${label} is not a format. Formats: ${FORMATS.join(', ')}; money and money0 take a currency: money:EUR or money:column.`);
            break;
          }
          if (spec.currency && 'path' in spec.currency) {
            const columns = this.sources.get(attrs['data'] ?? '');
            const column = spec.currency.path.join('.');
            if (spec.currency.path.length !== 1) this.error(where, `${label}: in a component, name the column of the currency: money:${q(spec.currency.path.at(-1) ?? '')}.`);
            else if (columns && !columns.includes(column)) {
              this.error(where, `${label}: column "${q(column)}" is not in data source "${q(attrs['data'] ?? '')}". Columns: ${columns.join(', ')}.`);
            }
          }
          break;
        }
        case 'data':
          if (!this.sources.has(value)) {
            this.error(where, `${label}: "${q(value)}" is not a declared data source. Declared: ${[...this.sources.keys()].join(', ') || 'none'}.`);
          } else this.used.add(value);
          break;
        case 'drill':
          if (!this.drills.has(value)) {
            this.error(where, `${label}: "${q(value)}" is not a declared detail list. Declared in "drill": ${[...this.drills.keys()].join(', ') || 'none'}.`);
          }
          break;
        case 'filters': {
          // filter:column pairs: a click sets each filter to that column's value in the row clicked.
          const columns = this.sources.get(attrs['data'] ?? '');
          for (const pair of value.split(',').map((p) => p.trim()).filter(Boolean)) {
            const [filter, column, ...rest] = pair.split(':').map((p) => p.trim());
            if (!filter || !column || rest.length) {
              this.error(where, `${label}: write filter:column pairs, comma separated, like person:ext. "${q(pair)}" is not one.`);
            } else if (!this.filters.has(filter)) {
              this.error(where, `${label}: "${q(filter)}" is not a declared filter. Declared: ${[...this.filters.keys()].join(', ') || 'none'}.`);
            } else if (columns && !columns.includes(column)) {
              this.error(where, `${label}: column "${q(column)}" is not in data source "${q(attrs['data'] ?? '')}". Columns: ${columns.join(', ')}.`);
            }
          }
          break;
        }
        case 'asset':
          // An image uploaded to the dashboard, by its id; one it does not hold draws an empty place.
          if (!ASSET_ID.test(value)) this.error(where, `${label} must be the id of an image uploaded to this dashboard (16 letters and digits, from the block's settings), not an address.`);
          break;
        case 'tab':
          if (!this.tabs.has(value)) {
            this.error(where, this.tabs.size ? `${label}: "${q(value)}" is not a declared tab. Tabs: ${[...this.tabs].join(', ')}.` : `${label} needs tabs declared in "tabs".`);
          }
          break;
        case 'edit': {
          const edit = this.edits.get(value);
          if (!edit) {
            this.error(where, `${label}: "${q(value)}" is not a declared editable table. Declared in "edits": ${[...this.edits.keys()].join(', ') || 'none'}.`);
            break;
          }
          // Each row shown must carry its key, and the values it changes, to be changed.
          const columns = this.sources.get(attrs['data'] ?? '');
          const missing = columns ? [...edit.key, ...edit.columns].filter((c) => !columns.includes(c)) : [];
          if (missing.length) {
            this.error(where, `${label}: data source "${q(attrs['data'] ?? '')}" needs the columns ${missing.map((m) => `"${q(m)}"`).join(', ')} of edit "${q(value)}". Columns: ${columns!.join(', ')}.`);
          }
          break;
        }
        case 'condition': {
          const cond = parseCondition(value);
          const source = attr.of ? attrs[attr.of] : undefined;
          const columns = source ? this.sources.get(source) : undefined;
          if (!cond) {
            this.error(where, `${label} is not a valid condition. Write column operator value, e.g. leads == 0 or status != 'won'.`);
            break;
          }
          if (!columns) break;
          const refs = [cond.left, ...(cond.right.kind === 'path' ? [cond.right.value] : [])];
          for (const ref of refs) {
            if (ref.length !== 1 || !columns.includes(ref[0]!)) {
              this.error(where, `${label}: "${q(ref.join('.'))}" is not a column of data source "${source}". Columns: ${columns.join(', ')}.`);
            }
          }
          break;
        }
        case 'column':
        case 'columns': {
          const source = attr.of ? attrs[attr.of] : undefined;
          const columns = source ? this.sources.get(source) : undefined;
          if (!columns) break;
          const names = attr.type === 'column' ? [value.trim()] : value.split(',').map((c) => c.trim()).filter(Boolean);
          if (!names.length) this.error(where, `${label} is empty.`);
          for (const c of names) {
            if (!columns.includes(c)) this.error(where, `${label}: column "${q(c)}" is not in data source "${source}". Columns: ${columns.join(', ')}.`);
          }
          break;
        }
      }
    }
  }

  walk(nodes: ChildNode[], scope: Scope, block: string, depth = 1) {
    const inBlock = `Block "${q(block)}"`;
    if (depth > MAX_DEPTH) {
      if (!this.#tooDeep.has(block)) {
        this.#tooDeep.add(block);
        this.error(inBlock, `Elements are nested more than ${MAX_DEPTH} levels deep. Use fewer levels.`);
      }
      return;
    }
    for (const node of nodes) {
      if (isText(node)) {
        this.checkText(node.data, scope, inBlock);
        continue;
      }
      if (!isTag(node)) {
        this.checkMarkup(node, inBlock);
        continue;
      }
      const el = node;
      const where = `${inBlock} <${q(el.name)}>`;
      const component = this.ctx.components.get(el.name);
      if (component) {
        let inner = scope;
        for (const [name, value] of Object.entries(el.attribs)) {
          if (name === 'data-each') this.error(where, 'Components cannot repeat with data-each; put them inside a repeated element.');
          if (name === 'data-if') inner = this.checkGenericAttribute(name, value, el, inner, where, true);
        }
        this.checkComponent(el, component, scope, where);
        this.placed.push({ ...this.#current, tag: el.name, label: el.attribs['label'] ?? el.attribs['title'], data: el.attribs['data'] });
        for (const child of el.children) if (!isTag(child) && !isText(child)) this.checkMarkup(child, where);
        if (el.children.some((c) => !(isText(c) && !c.data.trim()) && !isComment(c))) {
          this.error(where, `<${el.name}> draws itself; leave it empty.`);
        }
        continue;
      }
      if (el.name.startsWith('pt-')) {
        const available = [...this.ctx.components.keys()];
        this.error(where, `The component <${q(el.name)}> is not available to this team. Available: ${available.join(', ')}. Call list_components.`);
        continue;
      }
      if (!ALLOWED_TAGS.has(el.name)) {
        this.error(where, `<${q(el.name)}> is not allowed. ${(Object.hasOwn(NOT_YET, el.name) ? NOT_YET[el.name] : undefined) ?? `Allowed tags: ${ALLOWED_TAG_LIST.join(', ')}.`}`);
        continue;
      }
      if (el.name === 'a') {
        if (el.attribs['href'] === undefined) this.error(where, 'A link needs href="https://…".');
        if (el.attribs['data-drill'] !== undefined || el.attribs['data-open-tab'] !== undefined || Object.keys(el.attribs).some((n) => n.startsWith('data-filter-'))) {
          this.error(where, 'A link opens its address; a click that filters or opens a detail list goes on another element.');
        }
      }
      let inner = scope;
      // data-each first so the loop variable is visible to the element's own attributes.
      if (el.attribs['data-each'] !== undefined) inner = this.checkGenericAttribute('data-each', el.attribs['data-each'], el, inner, where, false);
      for (const [name, value] of Object.entries(el.attribs)) {
        if (name === 'data-each') continue;
        if (name === 'data-block' || name === 'data-width' || name === 'data-description') {
          this.error(where, `${name} only goes on the top-level <section> of a block.`);
          continue;
        }
        this.checkGenericAttribute(name, value, el, inner, where, false);
      }
      this.walk(el.children, inner, block, depth + 1);
    }
  }

  /** Whether the page nests so deep it was not read at all (parseMarkup). */
  pageTooDeep = false;

  /** The blocks of the page; with onlyTab, only the blocks of that tab. */
  checkPage(onlyTab?: string) {
    let dom: ReturnType<typeof parseMarkup>;
    try {
      dom = parseMarkup(this.html, { withStartIndices: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
    } catch (err) {
      if (!(err instanceof MarkupTooDeep)) throw err;
      this.pageTooDeep = true;
      // Named as the walk names it: the block it happens in, when the page got that far.
      const block = err.outermost?.name === 'section' ? err.outermost.attribs['data-block'] : undefined;
      this.error(block !== undefined ? `Block "${q(block)}"` : 'html', `Elements are nested more than ${MAX_DEPTH} levels deep. Use fewer levels.`);
      return;
    }
    const seen = new Set<string>();
    for (const node of dom.children) {
      if (isText(node)) {
        if (node.data.trim()) this.error('html', `Text outside a block: "${node.data.trim().slice(0, 40)}". Put everything inside <section data-block="Name">.`);
        continue;
      }
      if (!isTag(node)) {
        this.checkMarkup(node, 'html');
        continue;
      }
      if (node.name !== 'section' || node.attribs['data-block'] === undefined) {
        this.error('html', `Top-level <${q(node.name)}> found. The page is a list of blocks: <section data-block="Name" data-width="full|half|third|two-thirds|quarter">.`);
        continue;
      }
      const tab = node.attribs['data-tab'];
      if (onlyTab !== undefined && tab !== onlyTab) continue;
      const name = node.attribs['data-block'].trim();
      const label = `Block "${q(name)}"`;
      if (!name || name.length > 60) this.error('html', 'Every block needs a name of 1 to 60 characters in data-block.');
      else if (seen.has(name)) this.error('html', `Two blocks are named "${name}". Block names must be unique.`);
      seen.add(name);
      this.blocks.push(name);
      const width = node.attribs['data-width'];
      if (width !== undefined && !Object.hasOwn(WIDTHS, width)) this.error(label, `data-width must be one of: ${Object.keys(WIDTHS).join(', ')}.`);
      let scope: Scope = { vars: new Map() };
      if (node.attribs['data-each'] !== undefined) {
        this.error(label, 'A block cannot repeat; put data-each on an element inside it.');
      }
      if (this.tabs.size && tab === undefined) this.error(label, `The page has tabs: say this block's tab with data-tab (${[...this.tabs].join(', ')}).`);
      else if (tab !== undefined && !this.tabs.has(tab)) {
        this.error(label, this.tabs.size ? `data-tab="${q(tab)}" is not a declared tab. Tabs: ${[...this.tabs].join(', ')}.` : 'data-tab needs tabs declared in "tabs".');
      }
      const description = node.attribs['data-description'];
      if (description !== undefined) {
        if (!description.trim() || description.length > MAX_BLOCK_DESCRIPTION) this.error(label, `data-description takes 1 to ${MAX_BLOCK_DESCRIPTION} characters.`);
        if (description.includes('{{')) this.error(label, 'data-description is plain text: it cannot hold bindings. Write what the block measures and how to read it.');
      }
      for (const [attr, value] of Object.entries(node.attribs)) {
        if (attr === 'data-block' || attr === 'data-width' || attr === 'data-each' || attr === 'data-tab' || attr === 'data-description') continue;
        scope = this.checkGenericAttribute(attr, value, node, scope, label, false);
      }
      this.#current = { block: name, tab, index: this.blocks.length - 1 };
      this.walk(node.children, scope, name);
    }
  }
}

/** A component of the page and where it sits. */
interface Placed {
  block: string;
  tab: string | undefined;
  /** The block's place in the page, from 0. */
  index: number;
  tag: string;
  label: string | undefined;
  data: string | undefined;
}

/** Components that write their own figures, and what they write: a page should not say those twice. */
const WRITES_ITS_OWN: Record<string, string> = {
  'pt-pace': 'the total so far, the projection, the target and what is needed a day',
  'pt-abtest': "each variant's rate, its change on the control, the interval, the p value and what they mean",
  'pt-diverging': 'the net change and the biggest gain and drop',
  'pt-breakdown': "the total and each part's value and share",
  'pt-leaderboard': "each row's place, value, change and share",
};
/** Cards of single figures, the usual way a page says a figure again. */
const CARDS = new Set(['pt-kpi', 'pt-sparkline']);

/**
 * Figures a page may say twice: cards in the same block as a component that writes its own figures, or in
 * the block just before or after it reading the same data source; and a table of the same data source beside
 * a breakdown, ranking or list of changes. Warnings, not errors: a card next to such a component may say
 * something it does not. Cards of another source in the next block are another part of the page.
 */
export function repeatedFigures(placed: Placed[]): string[] {
  const out: string[] = [];
  for (const own of placed) {
    const writes = Object.hasOwn(WRITES_ITS_OWN, own.tag) ? WRITES_ITS_OWN[own.tag] : undefined;
    if (!writes) continue;
    const near = placed.filter((p) => p !== own && p.tab === own.tab && Math.abs(p.index - own.index) <= 1);
    const cards = near.filter((p) => CARDS.has(p.tag) && (p.index === own.index || (p.data !== undefined && p.data === own.data)));
    if (cards.length) {
      const names = cards.map((p) => `"${q(p.label ?? p.tag)}"`).join(', ');
      const blocks = [...new Set(cards.map((p) => `"${q(p.block)}"`))].join(', ');
      out.push(
        `The cards ${names} (block ${blocks}) sit next to <${own.tag}> (block "${q(own.block)}"), which already writes ${writes}. Remove the cards that repeat it, so the page says each figure once and never two ways of working one out; keep those that say something it does not.`,
      );
    }
    const tables = own.tag === 'pt-pace' || own.tag === 'pt-abtest' ? [] : near.filter((p) => p.tag === 'pt-table' && p.data !== undefined && p.data === own.data);
    for (const table of tables) {
      out.push(
        `<pt-table data="${q(table.data!)}"> (block "${q(table.block)}") lists the same data source as <${own.tag}> (block "${q(own.block)}"), which already writes ${writes}. Remove the table, or keep it only for columns the other does not show.`,
      );
    }
  }
  return out;
}

/** Checks a dashboard document. A document with errors must not be saved. */
const SCOPES = new Set(['row', 'col', 'rowgroup', 'colgroup']);
/** A language tag: a language, then regions or scripts (en, pt-BR, zh-Hant). */
const LANG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,3}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The paths of keys the input has and the checked document left out (unknown or misspelt), up to 10. */
function droppedKeys(input: unknown, kept: unknown, path: string[] = [], out: string[] = []): string[] {
  if (Array.isArray(input) && Array.isArray(kept)) {
    input.forEach((v, i) => droppedKeys(v, kept[i], [...path, String(i)], out));
  } else if (isRecord(input) && isRecord(kept)) {
    for (const [k, v] of Object.entries(input)) {
      if (out.length >= 10) break;
      if (!Object.hasOwn(kept, k)) out.push([...path, k].join('.'));
      else droppedKeys(v, kept[k], [...path, k], out);
    }
  }
  return out;
}

/** The name among these, written with capitals, that an attribute name (always lower case in HTML) stands for. */
function withCapitals(lower: string, names: Iterable<string>): string | undefined {
  for (const n of names) if (n !== lower && n.toLowerCase() === lower) return n;
  return undefined;
}

export function validateDashboard(input: unknown, ctx: ValidationContext): ValidationResult {
  const shape = DashboardDocSchema.safeParse(input);
  if (!shape.success) {
    return {
      ok: false,
      errors: shape.error.issues.map((i) => `${i.path.join('.') || 'document'}: ${i.message}`),
      warnings: [],
      blocks: [],
    };
  }
  const doc = shape.data;
  const c = new Checker(ctx, doc.html);
  // A misspelt setting is left out of what is saved: say so, rather than lose it without a word.
  for (const path of droppedKeys(input, doc)) c.warnings.push(`"${path}" is not a setting of the page and was left out: check its spelling.`);

  for (const tab of doc.tabs ?? []) {
    if (!validName(tab.id)) c.error('tabs', `"${tab.id}" is not a valid tab id (letters, digits, underscore).`);
    else if (c.tabs.has(tab.id)) c.error('tabs', `Tab "${tab.id}" is declared twice.`);
    else c.tabs.add(tab.id);
  }

  for (const f of doc.filters ?? []) {
    if (!validName(f.name)) c.error('filters', `"${f.name}" is not a valid filter name (letters, digits, underscore).`);
    else if (isReservedQueryName(f.name))
      c.error('filters', `"${f.name}" is a name the page's address uses for itself (${RESERVED_QUERY_NAMES.join(', ')}): call the filter something else, such as ${f.name}_choice.`);
    if (f.type === 'list' && f.multiple === false && (f.default?.length ?? 0) > 1) {
      c.error(`filters.${f.name}`, 'A list of one choice (multiple: false) opens on one default choice at most.');
    }
    if ((f.type === 'parameter' || f.type === 'number_range') && f.min !== undefined && f.max !== undefined && f.min >= f.max) {
      c.error(`filters.${f.name}`, `min (${f.min}) must be below max (${f.max}).`);
    } else if (f.type === 'parameter') {
      if ((f.min !== undefined && f.default < f.min) || (f.max !== undefined && f.default > f.max)) {
        c.error(`filters.${f.name}`, `The default (${f.default}) must be between min and max.`);
      }
    }
    if (c.filters.has(f.name)) c.error('filters', `Filter "${f.name}" is declared twice.`);
    else c.filters.set(f.name, f.type);
    for (const tab of f.tabs ?? []) {
      if (!c.tabs.has(tab)) c.error(`filters.${f.name}`, `tabs: "${tab}" is not a declared tab. Tabs: ${[...c.tabs].join(', ') || 'none (declare them in "tabs")'}.`);
    }
  }

  for (const [name, entry] of Object.entries(doc.data ?? {})) {
    const where = `data.${name}`;
    if (!validName(name) || name === 'filters') {
      c.error(where, 'Data source names use letters, digits and underscores, and cannot be "filters".');
      continue;
    }
    const ds = ctx.datasets.get(entry.dataset);
    if (!ds) {
      c.error(where, `Dataset "${entry.dataset}" does not exist in this team. Datasets: ${[...ctx.datasets.keys()].join(', ') || 'none (create one with save_dataset)'}.`);
      continue;
    }
    c.sources.set(name, ds.columns.map((col) => col.name));
    c.checkParams(where, entry.dataset, ds, entry.params ?? {});
  }

  for (const [name, entry] of Object.entries(doc.drill ?? {})) {
    const where = `drill.${name}`;
    if (!validName(name)) {
      c.error(where, 'Detail list names use letters, digits and underscores.');
      continue;
    }
    const ds = ctx.datasets.get(entry.dataset);
    if (!ds) {
      c.error(where, `Dataset "${entry.dataset}" does not exist in this team. Datasets: ${[...ctx.datasets.keys()].join(', ') || 'none'}.`);
      continue;
    }
    c.checkParams(where, entry.dataset, ds, entry.params ?? {}, entry.inputs);
    for (const column of Object.keys(entry.headers ?? {})) {
      if (!ds.columns.some((col) => col.name === column)) {
        c.error(where, `headers: "${q(column)}" is not a column of dataset "${entry.dataset}". Columns: ${ds.columns.map((col) => col.name).join(', ')}.`);
      }
    }
    for (const input of entry.inputs) {
      const def = ds.parameters.find((p) => p.name === input);
      if (!def) c.error(where, `inputs: dataset "${entry.dataset}" has no parameter "${input}". Parameters: ${ds.parameters.map((p) => p.name).join(', ')}.`);
      else if (entry.params && Object.hasOwn(entry.params, input)) c.error(where, `"${input}" is both bound in params and listed in inputs; keep it in one place.`);
      // A list parameter takes its values one per line (a page's platform.drill sends an array that way).
      else if (def.default === undefined) c.error(where, `Input "${input}" needs a default in the dataset (e.g. ''), so clicks that do not set it still work.`);
    }
    c.drills.set(name, entry.inputs);
  }

  for (const [name, entry] of Object.entries(doc.edits ?? {})) {
    const where = `edits.${name}`;
    if (!validName(name)) {
      c.error(where, 'Editable table names use letters, digits and underscores.');
      continue;
    }
    const both = entry.key.filter((k) => entry.columns.includes(k));
    if (both.length) c.error(where, `${both.map((b) => `"${q(b)}"`).join(', ')} is both a key and a column to change: a key names the row and does not change.`);
    c.edits.set(name, { key: entry.key, columns: entry.columns });
  }

  for (const f of doc.filters ?? []) {
    if (f.type !== 'list') continue;
    const columns = c.sources.get(f.options.data);
    if (!columns) {
      c.error(`filters.${f.name}`, `options.data "${f.options.data}" is not a declared data source.`);
      continue;
    }
    for (const col of [f.options.column, ...(f.options.count ? [f.options.count] : [])]) {
      if (!columns.includes(col)) c.error(`filters.${f.name}`, `Column "${q(col)}" is not in data source "${f.options.data}". Columns: ${columns.join(', ')}.`);
    }
  }
  // A page made outside draws itself: no blocks, no tabs; its own code reads the data sources.
  if (doc.page) {
    if (doc.html.trim()) c.error('html', 'A page made outside the platform draws this dashboard: leave html empty, or remove "page" to draw it with blocks.');
    if (doc.tabs?.length) c.error('tabs', 'A page made outside the platform has no tabs: its own code shows its parts.');
    return { ok: c.errors.length === 0, errors: c.errors, warnings: c.warnings, blocks: [], doc };
  }
  c.checkPage();
  if (c.pageTooDeep) return { ok: false, errors: c.errors, warnings: c.warnings, blocks: [], doc };
  if (!c.blocks.length && !c.errors.length) c.error('html', 'Add at least one block: <section data-block="Name">…</section>.');

  // A list filter's choices come from a data source: that counts as a use.
  const forFilters = new Set((doc.filters ?? []).flatMap((f) => (f.type === 'list' ? [f.options.data] : [])));
  for (const [name] of c.sources) {
    if (!c.used.has(name) && !forFilters.has(name)) c.warnings.push(`Data source "${name}" is declared but not used.`);
  }
  for (const tab of c.tabs) {
    if (!blocksOfTab(doc.html, tab).length) c.warnings.push(`Tab "${tab}" has no blocks.`);
  }
  c.warnings.push(...repeatedFigures(c.placed));

  return { ok: c.errors.length === 0, errors: c.errors, warnings: c.warnings, blocks: c.blocks, doc };
}

/** What a filter is: a period, a list of choices, a text to search, a range of numbers, or a number the viewer sets (what if). */
export type FilterKind = 'date_range' | 'list' | 'search' | 'number_range' | 'parameter';

/** The filters a data source's parameters read. */
function filtersRead(params: Record<string, unknown> | undefined): string[] {
  const out = new Set<string>();
  for (const value of Object.values(params ?? {})) {
    const m = typeof value === 'string' ? PARAM_FILTER_REF.exec(value) : null;
    if (m) out.add(m[1]!);
  }
  return [...out];
}

/** For each list filter, the other declared filters its options' data source reads. */
function filterReads(doc: Pick<DashboardDoc, 'filters' | 'data'>): Map<string, string[]> {
  const declared = new Set((doc.filters ?? []).map((f) => f.name));
  const out = new Map<string, string[]>();
  for (const f of doc.filters ?? []) {
    if (f.type !== 'list') continue;
    const entry = doc.data && Object.hasOwn(doc.data, f.options.data) ? doc.data[f.options.data] : undefined;
    const read = filtersRead(entry?.params).filter((n) => n !== f.name && declared.has(n));
    if (read.length) out.set(f.name, read);
  }
  return out;
}

/** Groups of filters that read each other, directly or through others (Tarjan's strongly connected components). */
function circles(reads: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const out: string[][] = [];
  let next = 0;
  const visit = (name: string) => {
    index.set(name, next);
    low.set(name, next);
    next += 1;
    stack.push(name);
    onStack.add(name);
    for (const to of reads.get(name) ?? []) {
      if (!index.has(to)) {
        visit(to);
        low.set(name, Math.min(low.get(name)!, low.get(to)!));
      } else if (onStack.has(to)) low.set(name, Math.min(low.get(name)!, index.get(to)!));
    }
    if (low.get(name) === index.get(name)) {
      const group: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        group.push(member);
      } while (member !== name);
      if (group.length > 1) out.push(group.reverse());
    }
  };
  for (const name of reads.keys()) if (!index.has(name)) visit(name);
  return out;
}

/**
 * Faceted lists: list filters whose choices read each other (brands, sources
 * and lead types, each counted within what the others have chosen). Each
 * keeps its choices when another changes, and none is dropped for having no
 * rows with the others: that combination shows no data. One group per circle.
 */
export function facetGroups(doc: Pick<DashboardDoc, 'filters' | 'data'>): string[][] {
  return circles(filterReads(doc));
}

/**
 * Dependent filters: for each list filter whose choices come from a data
 * source that reads other filters, those filters (any kind). A city filter
 * whose choices are the cities of the chosen countries follows the country
 * filter. A source that reads its own filter does not count, and neither do
 * lists that read each other: they are facets (facetGroups), not levels.
 */
export function filterDependencies(doc: Pick<DashboardDoc, 'filters' | 'data'>): Map<string, string[]> {
  const reads = filterReads(doc);
  const groupOf = new Map<string, number>();
  circles(reads).forEach((group, i) => group.forEach((name) => groupOf.set(name, i)));
  const out = new Map<string, string[]>();
  for (const [name, read] of reads) {
    const group = groupOf.get(name);
    const kept = group === undefined ? read : read.filter((p) => groupOf.get(p) !== group);
    if (kept.length) out.set(name, kept);
  }
  return out;
}

/**
 * The list filters that follow another list or a search, each after the
 * filters it follows: the order their choices are read in, so a choice left
 * over from a country no longer chosen is dropped before the cities of the
 * next level are read. A list whose choices only follow the period (the
 * brands with sales in it) keeps what is chosen: a brand without sales in a
 * period shows no data, not every brand's.
 */
export function dependentFilters(doc: Pick<DashboardDoc, 'filters' | 'data'>) {
  const byName = new Map((doc.filters ?? []).map((f) => [f.name, f]));
  const structural = (p: string) => byName.get(p)?.type === 'list' || byName.get(p)?.type === 'search';
  const deps = new Map([...filterDependencies(doc)].filter(([, parents]) => parents.some(structural)));
  const out: Extract<NonNullable<DashboardDoc['filters']>[number], { type: 'list' }>[] = [];
  const placed = new Set<string>();
  const place = (name: string, seen: Set<string>) => {
    if (placed.has(name) || seen.has(name)) return;
    seen.add(name);
    for (const parent of deps.get(name) ?? []) place(parent, seen);
    const f = byName.get(name);
    placed.add(name);
    if (f?.type === 'list' && deps.has(name)) out.push(f);
  };
  for (const name of deps.keys()) place(name, new Set());
  return out;
}

/** Splits a page into its top-level blocks, keeping the exact source of each. */
export function splitBlocks(html: string): { name: string; start: number; end: number }[] {
  const dom = parseMarkup(html, { withStartIndices: true, withEndIndices: true, lowerCaseTags: true });
  const out: { name: string; start: number; end: number }[] = [];
  for (const node of dom.children) {
    if (isTag(node) && node.name === 'section' && node.attribs['data-block'] !== undefined && node.startIndex !== null && node.endIndex !== null) {
      out.push({ name: node.attribs['data-block'].trim(), start: node.startIndex, end: node.endIndex + 1 });
    }
  }
  return out;
}

/** The source text of the blocks of one tab. */
export function blocksOfTab(html: string, tab: string): string[] {
  const dom = parseMarkup(html, { withStartIndices: true, withEndIndices: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  const out: string[] = [];
  for (const node of dom.children) {
    if (isTag(node) && node.attribs['data-tab'] === tab && node.startIndex !== null && node.endIndex !== null) {
      out.push(html.slice(node.startIndex, node.endIndex + 1));
    }
  }
  return out;
}

/**
 * The data sources a tab needs: those its blocks read, found the way the
 * validator resolves every reference (bindings and their currency columns,
 * loops, conditions, component attributes), and the choices of the filters
 * it shows. Null when the page has no tabs (it needs them all).
 * components: the component specs, to know which attributes name a data source.
 */
export function sourcesForTab(doc: DashboardDoc, tab: string | undefined, components: Map<string, ComponentSpec>): Set<string> | null {
  if (!doc.tabs?.length) return null;
  const active = doc.tabs.some((t) => t.id === tab) ? tab! : doc.tabs[0]!.id;
  // Only which sources are read matters: every declared one, without its columns; problems are ignored.
  const c = new Checker({ datasets: new Map(), components }, doc.html);
  for (const name of Object.keys(doc.data ?? {})) if (validName(name) && name !== 'filters') c.sources.set(name, []);
  for (const f of doc.filters ?? []) c.filters.set(f.name, f.type);
  for (const [name, entry] of Object.entries(doc.drill ?? {})) c.drills.set(name, entry.inputs);
  for (const [name, entry] of Object.entries(doc.edits ?? {})) c.edits.set(name, { key: entry.key, columns: entry.columns });
  for (const t of doc.tabs) c.tabs.add(t.id);
  c.checkPage(active);
  const used = new Set(c.used);
  for (const f of doc.filters ?? []) {
    if (f.type === 'list' && (!f.tabs || f.tabs.includes(active))) used.add(f.options.data);
  }
  return used;
}
