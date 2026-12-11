import { dataAttr, eventsAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const lineChart: ComponentManifest = {
  tag: 'pt-line-chart',
  title: 'Line chart',
  description: 'Shows how values change over time or another ordered axis. Either several y columns (one line each), or one y column split into lines by a series column (long format: one row per date and series). Dates and numbers are put in order, whatever the order of the rows; rows with the same x add up. dashed draws some columns as dashed lines (the period before); target draws a line across at a goal. forecast carries one line on with a straight-line forecast and its range. scenarios carries it on under several rates of growth. forecast-by="weekday" forecasts daily data with a weekly rhythm.',
  attributes: {
    data: dataAttr('ordered by x'),
    x: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the x values, usually a date.',
    },
    y: {
      type: 'columns',
      of: 'data',
      required: true,
      description: 'Column(s) with the values, comma separated. With series, only one column.',
    },
    series: {
      type: 'column',
      of: 'data',
      description: 'Column whose values split the rows into lines, e.g. campaign. Up to 8 lines; the rest are grouped as Other.',
    },
    labels: {
      type: 'string',
      description: 'Line names, comma separated, in the order of y (without series).',
    },
    area: {
      type: 'boolean',
      default: false,
      description: 'Fill the area under a single line.',
    },
    format: {
      type: 'format',
      description: "How to show the values. For money: money or money0 in the page's currency, money:EUR for a fixed one, or money:currency to take each row's currency from that column. Amounts in several currencies are not drawn on one scale.",
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 800, default: 280 }),
    choices: {
      type: 'string',
      description: 'A switch between measures: column:Label:format items, e.g. "spend:Spend:eur, clicks:Clicks:int". The first column in y is selected at first.',
    },
    target: {
      type: 'number',
      description: 'A line across the chart at this value (a goal, a budget, a limit), dashed, with its name and value at its end. The value axis reaches it when the lines stay short of it.',
    },
    'target-label': {
      type: 'string',
      description: 'Name of the line drawn at target. Default: Target.',
    },
    dashed: {
      type: 'columns',
      of: 'data',
      description: 'Columns of y drawn as dashed lines, such as the same days of the period before: one line against what it is compared with is drawn in the page’s accent, a lone dashed one in grey. Not with series.',
    },
    forecast: {
      type: 'number',
      min: 1,
      max: 60,
      description: 'With one line: carry it this many points on by a straight line through its points, dashed, with a band where 8 values in 10 would fall. Dates go on a month or the last gap apart.',
    },
    scenarios: {
      type: 'string',
      description: 'With one line: carry it on from its last value under each scenario, as name:growth a point, e.g. "Low:1%, Base:3%, High:6%", for forecast points (6 by default). With target, says when each one gets there. Takes the place of the straight-line forecast.',
    },
    'forecast-by': {
      type: 'enum',
      values: ['line', 'weekday'],
      default: 'line',
      description: 'line: the forecast is a straight line through the points. weekday: each day ahead is the average of the same weekday over the last four weeks, for daily data with a weekly rhythm (low weekends). weekday needs one point a day.',
    },
    events: eventsAttr(),
  },
  example: '<pt-line-chart data="daily_by_campaign" x="day" y="leads" series="campaign" format="num" title="Leads per day"></pt-line-chart>',
};
