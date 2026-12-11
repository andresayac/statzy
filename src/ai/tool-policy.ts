/**
 * What the assistant's loop does with each tool, in one table: which modes
 * offer it, whether its rows are evidence, whether its result stays in a long
 * conversation, whether it changes a dashboard and runs alone. A new tool is
 * one row here (test/tool-policy.test.ts checks every tool has one).
 */
export interface ToolPolicy {
  /** Reads only: the analysis assistant may use it. */
  analysis?: true;
  /** The creation wizard's plan and proposals may use it. */
  planning?: true;
  /** Its rows become evidence an answer can cite. */
  evidence?: true;
  /** Its result is never cleared from a long conversation: the model goes on following it (instructions, reference). */
  keepResult?: true;
  /** Saves a dashboard's draft: the change is shown to the person and can be undone. */
  savesDashboard?: true;
  /** Changes part of a dashboard: one asked for with another in the same step goes on top of it. */
  localEdit?: true;
  /**
   * Runs alone, in the model's order, after everything asked before it in the same step:
   * writes (a dashboard may use a dataset saved just before it, two edits of one dashboard
   * must not race) and the answers that end a turn.
   */
  alone?: true;
  /** What to do instead, for a result that was too long. */
  cutAdvice?: string;
}

const READ = { analysis: true, planning: true } as const;

export const TOOL_POLICY: Record<string, ToolPolicy> = {
  // The team's data and its rules.
  get_workspace: { ...READ, keepResult: true },
  read_guide: { ...READ, keepResult: true, cutAdvice: 'Read one section, or a range of lines.' },
  // Its matches point to passages; the passage that matters is read with read_guide, and kept.
  search_guides: { ...READ, cutAdvice: 'Add a word, or name a guide.' },
  list_tables: { ...READ, cutAdvice: 'Narrow it with connection and database.' },
  describe_table: { ...READ, cutAdvice: 'Ask for fewer sample rows.' },
  run_query: { ...READ, evidence: true, cutAdvice: 'Aggregate, filter or select fewer columns.' },
  list_datasets: { ...READ, cutAdvice: 'Ask for one dataset by name.' },
  // What happened on the days in question, as the team wrote it down: a reason, not a figure.
  list_events: { ...READ, cutAdvice: 'Ask for fewer days with from and to, or one kind.' },
  list_metrics: { ...READ, keepResult: true, cutAdvice: 'Name one metric.' },
  run_dataset: { ...READ, evidence: true, cutAdvice: 'Pass parameters that return fewer rows, or write a query that aggregates.' },
  save_dataset: { alone: true },
  // Notes wait as suggestions a person accepts: they change nobody's page.
  document_dataset: { alone: true },
  propose_metric: { alone: true },
  // Dashboards.
  list_dashboards: { ...READ, cutAdvice: 'Search with query.' },
  get_dashboard: {
    ...READ,
    cutAdvice:
      'The page was not read whole: do not save it with save_dashboard, which would drop the blocks you did not see. Change blocks with edit_dashboard_block or replace_in_dashboard.',
  },
  get_dashboard_guide: { planning: true, keepResult: true },
  list_components: { planning: true, keepResult: true },
  get_component_guide: {},
  get_shared_template: { planning: true },
  list_dashboard_versions: { cutAdvice: 'Ask for fewer versions with limit.' },
  validate_dashboard: {},
  view_dashboard: {},
  save_dashboard: { savesDashboard: true, alone: true },
  edit_dashboard_block: { savesDashboard: true, localEdit: true, alone: true },
  replace_in_dashboard: { savesDashboard: true, localEdit: true, alone: true },
  propose_component: { alone: true },
  // Pages made outside the platform: outside MCP clients only.
  save_page: {},
  get_page_files: {},
  // The answers that end a turn, added by the loop itself.
  submit_analysis: { alone: true },
  // Draws from evidence the conversation already has: it reads nothing new.
  show_visual: {},
  // They only propose: the person confirms on a card (platform-actions.ts).
  propose_scheduled_question: {},
  propose_delivery: {},
  // A note the person confirms: theirs, or one for the team's guides a lead reviews (assistant-memory.ts).
  remember: {},
  // SQL over results already read, in a sandbox: it reads nothing new; the loop keeps its result as evidence itself.
  compute: { cutAdvice: 'Aggregate, or return fewer columns.' },
  submit_plan: { alone: true },
  submit_proposals: { alone: true },
};

function named(key: keyof ToolPolicy): Set<string> {
  return new Set(Object.entries(TOOL_POLICY).flatMap(([name, policy]) => (policy[key] ? [name] : [])));
}

/** Tools the analysis assistant may use: reading only. */
export const ANALYSIS_TOOLS = named('analysis');
/** What the plan and proposal steps may use: reading the team's data, and the format of dashboards. */
export const PLANNING_TOOLS = named('planning');
/** Tools whose results become evidence that the answer can cite. */
export const EVIDENCE_TOOLS = named('evidence');
/** Tools whose results are never cleared from a long conversation. */
export const KEEP_RESULTS_OF = [...named('keepResult')];
export const DASHBOARD_TOOLS = named('savesDashboard');
export const RUN_ALONE = named('alone');
export const LOCAL_EDITS = named('localEdit');

/** What to do instead, for a result that was too long, by tool. */
export function cutAdviceFor(tool: string): string {
  return (Object.hasOwn(TOOL_POLICY, tool) ? TOOL_POLICY[tool]!.cutAdvice : undefined) ?? 'Ask for less.';
}
