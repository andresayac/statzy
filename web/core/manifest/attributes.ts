import type { AttributeManifest } from './types.js';

/**
 * Attributes several components share, written once: the same words for the same thing wherever the assistant
 * reads them (list_components), with what differs (what one row is, what a click lands on) given by each component.
 */

/** The data source a component reads, and what one row of it is when the component needs a shape. */
export const dataAttr = (rows?: string): AttributeManifest => ({
  type: 'data',
  required: true,
  description: rows ? `Data source, ${rows}.` : 'Data source.',
});

/** The title above a component: above "the chart", "the table"… or above "it". */
export const titleAttr = (above: string): AttributeManifest => ({
  type: 'string',
  description: `Title above ${above === 'it' ? 'it' : `the ${above}`}.`,
});

/** A drawing's height in pixels, within bounds; its default as a number, or in words when it depends on the data. */
export const heightAttr = (o: { min: number; max: number; default?: number; of?: string; defaultText?: string }): AttributeManifest => ({
  type: 'number',
  min: o.min,
  max: o.max,
  ...(o.default !== undefined ? { default: o.default } : {}),
  description: `Height${o.of ? ` of the ${o.of}` : ''} in pixels.${o.defaultText ? ` Default: ${o.defaultText}.` : ''}`,
});

/** How a change from the previous value is written. */
export const changeAttr = (): AttributeManifest => ({
  type: 'enum',
  values: ['percent', 'points'],
  default: 'percent',
  description:
    'How a change is written. percent: against the previous value (+12 %). points: for a rate (format pct or ratio), the difference in percentage points (from 30 % to 33 % is +3 pts, not +10 %). Other formats always use percent.',
});

/** A detail list a click opens. */
export const drillAttr = (on: string, more?: string): AttributeManifest => ({
  type: 'drill',
  description: `Detail list (declared in "drill") that opens when someone clicks ${on}.${more ? ` ${more}` : ''}`,
});

/** The page's filters a click sets from the row clicked, and what a tab opened with them shows. */
export const clickFiltersAttr = (o: { on: string; from: 'row' | 'columns'; example: string; more?: string; view: string }): AttributeManifest => ({
  type: 'filters',
  description: `Filters a click on ${o.on} sets, from its ${o.from}: filter:column pairs, e.g. "${o.example}".${o.more ? ` ${o.more}` : ''} With click-tab, ${o.view}.`,
});

/** The tab a click opens, with click-filters set. */
export const clickTabAttr = (on: string): AttributeManifest => ({
  type: 'tab',
  description: `Tab a click on ${on} opens, with click-filters set.`,
});

/** A long table kept within a height, scrolling inside. */
export const maxHeightAttr = (): AttributeManifest => ({
  type: 'number',
  min: 160,
  max: 1200,
  description:
    'Keep a long table within this height in pixels, scrolling inside with its header (and its totals, when it has them) in view. Only with a mouse on screens at least 768 px wide; on phones and tablets the whole table shows.',
});

/** The team's calendar on a time chart: its events on the days they happened (members only). */
export const eventsAttr = (): AttributeManifest => ({
  type: 'string',
  description:
    "Marks the team's calendar on the chart when x is dates in order: on for every event, or a kind (launch, incident, campaign, holiday, note), several separated by commas. A dotted line on a day, a light band over days, each named on hover and in the chart's table. Only people of the team see them: a share link or an embed shows none.",
});
