import { Check, X } from 'lucide-react';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../ui';

/** How the assistant's steps are named and marked, in the chat and in the creation wizard. */

/** Tools with a label of their own; the test reads the server's tools to keep this list whole. */
export const TOOL_KEYS = new Set([
  'get_workspace',
  'list_tables',
  'describe_table',
  'run_query',
  'compute',
  'list_datasets',
  'list_events',
  'list_metrics',
  'propose_metric',
  'remember',
  'save_dataset',
  'document_dataset',
  'run_dataset',
  'get_dashboard_guide',
  'list_components',
  'list_dashboards',
  'get_dashboard',
  'validate_dashboard',
  'save_dashboard',
  'edit_dashboard_block',
  'replace_in_dashboard',
  'read_guide',
  'list_dashboard_versions',
  'view_dashboard',
  'propose_component',
  'get_component_guide',
  'search_guides',
  'get_shared_template',
  'save_page',
  'get_page_files',
]);

/** A tool of one of the team's applications, as the assistant sees it: app_<app>__<tool>. */
export function appToolOf(name: string): { app: string; tool: string } | null {
  const m = /^app_([a-z][a-z0-9_]*?)__(.+)$/.exec(name);
  return m ? { app: m[1]!, tool: m[2]! } : null;
}

export function toolLabel(name: string): string {
  if (TOOL_KEYS.has(name)) return t(`chat.tool.${name}` as MessageKey);
  // The API's tool search, for the tools of the team's applications.
  if (name.startsWith('tool_search_tool')) return t('chat.tool.search_apps');
  const app = appToolOf(name);
  return app ? t('chat.tool.app', app) : name;
}

export function StepMark({ ok, running }: { ok: boolean | null; running: boolean }) {
  if (ok === true) return <Icon icon={Check} className="chat-mark ok" />;
  if (ok === false) return <Icon icon={X} className="chat-mark bad" />;
  return <span className={`chat-dot${running ? ' running' : ''}`} aria-hidden="true" />;
}
