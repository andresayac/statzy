/**
 * The core plugin's manifest, as plugins/core/plugin.json is written from it (scripts/core-manifest.ts, part of
 * pnpm run build:core): the plugin, then each component's own file, in the order the block library lists them.
 * Attributes several components share are written once (attributes.ts).
 */

import type { PluginManifest } from './types.js';
import { kpi } from './kpi.js';
import { barChart } from './bar-chart.js';
import { lineChart } from './line-chart.js';
import { table } from './table.js';
import { tree } from './tree.js';
import { comboChart } from './combo-chart.js';
import { sparkline } from './sparkline.js';
import { progress } from './progress.js';
import { pivot } from './pivot.js';
import { treemap } from './treemap.js';
import { sankey } from './sankey.js';
import { scatter } from './scatter.js';
import { histogram } from './histogram.js';
import { heatmap } from './heatmap.js';
import { calendar } from './calendar.js';
import { timeline } from './timeline.js';
import { profile } from './profile.js';
import { leaderboard } from './leaderboard.js';
import { breakdown } from './breakdown.js';
import { dumbbell } from './dumbbell.js';
import { waterfall } from './waterfall.js';
import { feed } from './feed.js';
import { status } from './status.js';
import { cohort } from './cohort.js';
import { boxplot } from './boxplot.js';
import { pace } from './pace.js';
import { board } from './board.js';
import { metricList } from './metric-list.js';
import { diverging } from './diverging.js';
import { abtest } from './abtest.js';
import { month } from './month.js';
import { image } from './image.js';

export const manifest: PluginManifest = {
  name: 'core',
  version: '0.18.0',
  title: 'Core components',
  description: 'Key figures and trends, lists of metrics, bar, line and combined charts with target lines, forecasts and scenarios, progress toward goals as bars or rings, pace toward a target, tables with bars, split bars and status lights, pivot tables with subtotals, hierarchical breakdowns, treemaps, flows between stages, scatter charts, histograms with percentiles and limits, heat maps, calendars, months of events, timelines and Gantt charts, profile cards, rankings and podiums, parts of a whole, before-and-after comparisons, changes either side of zero, bridges between totals, event lists, status by day, cohort tables, spread by group, boards by stage, A/B tests and images. Built in and available to every team.',
  entry: 'index.js',
  components: [kpi, barChart, lineChart, table, tree, comboChart, sparkline, progress, pivot, treemap, sankey, scatter, histogram, heatmap, calendar, timeline, profile, leaderboard, breakdown, dumbbell, waterfall, feed, status, cohort, boxplot, pace, board, metricList, diverging, abtest, month, image],
  translations: {
    es: {
      title: 'Componentes básicos',
      description: 'Cifras clave y tendencias, listas de métricas, gráficos de barras, de líneas y combinados con líneas de objetivo, previsiones y escenarios, avance hacia objetivos en barras o anillos, ritmo hacia un objetivo, tablas con barras, barras de reparto y semáforos, tablas dinámicas con subtotales, desgloses jerárquicos, treemaps, flujos entre etapas, gráficos de dispersión, histogramas con percentiles y límites, mapas de calor, calendarios, meses de eventos, líneas de tiempo y diagramas de Gantt, fichas de perfil, rankings y podios, partes de un todo, comparaciones de antes y después, cambios a ambos lados de cero, puentes entre totales, listas de eventos, estado por día, tablas de cohortes, dispersión por grupo, tableros por etapas, tests A/B e imágenes. Vienen con la plataforma y los tiene cada equipo.',
    },
    pt: {
      title: 'Componentes básicos',
      description: 'Números-chave e tendências, listas de métricas, gráficos de barras, de linhas e combinados com linhas de meta, previsões e cenários, progresso em relação a metas em barras ou anéis, ritmo em direção à meta, tabelas com barras, barras de distribuição e semáforos, tabelas dinâmicas com subtotais, detalhamentos hierárquicos, treemaps, fluxos entre etapas, gráficos de dispersão, histogramas com percentis e limites, mapas de calor, calendários, meses de eventos, linhas do tempo e gráficos de Gantt, fichas de perfil, rankings e pódios, partes de um todo, comparações de antes e depois, variações dos dois lados do zero, pontes entre totais, listas de eventos, status por dia, tabelas de coortes, dispersão por grupo, quadros por etapas, testes A/B e imagens. Vêm com a plataforma e todas as equipes os têm.',
    },
    fr: {
      title: 'Composants de base',
      description: 'Chiffres clés et tendances, listes d’indicateurs, graphiques à barres, en courbes et combinés avec lignes d’objectif, prévisions et scénarios, progression vers des objectifs en barres ou en anneaux, rythme vers un objectif, tableaux avec barres, barres de répartition et voyants, tableaux croisés avec sous-totaux, ventilations hiérarchiques, treemaps, flux entre étapes, nuages de points, histogrammes avec centiles et limites, cartes de chaleur, calendriers, mois d’événements, frises chronologiques et diagrammes de Gantt, fiches de profil, classements et podiums, parties d’un tout, comparaisons avant-après, variations de part et d’autre de zéro, ponts entre totaux, listes d’événements, statut par jour, tableaux de cohortes, dispersion par groupe, tableaux par étape, tests A/B et images. Ils sont fournis avec la plateforme et chaque équipe les a.',
    },
  },
};
