import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMPUTE, SHOW_VISUAL, SUBMIT_ANALYSIS } from '../src/ai/analysis.js';
import { PLATFORM_ACTIONS } from '../src/ai/platform-actions.js';
import { SUBMIT_PLAN, SUBMIT_PROPOSALS } from '../src/ai/create.js';
import { ANALYSIS_TOOLS, EVIDENCE_TOOLS, PLANNING_TOOLS, RUN_ALONE, TOOL_POLICY } from '../src/ai/tool-policy.js';
import { BUILD_BUDGET, profileFor } from '../src/ai/profiles.js';

/** Every tool the assistant can call has one row of policy, and every row is a tool that exists. */

const registered = [...readFileSync('src/mcp.ts', 'utf8').matchAll(/registerTool\(\s*'(\w+)'/g)].map((m) => m[1]!);
/** Tools the loop itself handles: the answers that end a turn, showing a visual, computing over results. */
const answers = [SUBMIT_ANALYSIS, SUBMIT_PLAN, SUBMIT_PROPOSALS, SHOW_VISUAL, COMPUTE, ...PLATFORM_ACTIONS];

describe('the tools’ policy', () => {
  it('has a row for every tool of the platform and every answer that ends a turn', () => {
    expect(registered.length).toBeGreaterThan(20);
    expect([...registered, ...answers].filter((name) => !Object.hasOwn(TOOL_POLICY, name))).toEqual([]);
  });

  it('names no tool that does not exist', () => {
    expect(Object.keys(TOOL_POLICY).filter((name) => !registered.includes(name) && !answers.includes(name))).toEqual([]);
  });

  it('lets the analysis assistant and the plan only read, and runs every write alone', () => {
    for (const name of [...ANALYSIS_TOOLS, ...PLANNING_TOOLS]) expect(TOOL_POLICY[name]!.alone, name).toBeUndefined();
    for (const name of ['save_dataset', 'save_dashboard', 'edit_dashboard_block', 'replace_in_dashboard', 'propose_component']) expect(RUN_ALONE.has(name), name).toBe(true);
    expect([...EVIDENCE_TOOLS].every((name) => ANALYSIS_TOOLS.has(name))).toBe(true);
    for (const name of ANALYSIS_TOOLS) expect(PLANNING_TOOLS.has(name), name).toBe(true);
  });
});

describe('the assistant’s profiles', () => {
  const platform = registered.map((name) => ({ name }));
  const apps = [{ name: 'app_crm__find' }];

  it('give the analysis assistant only reading tools, the applications’ and its answer, with a budget per question', () => {
    const p = profileFor('analysis');
    const names = p.tools(platform, apps).map((t) => ('name' in t ? t.name : ''));
    expect(names).toContain('run_query');
    expect(names).toContain('app_crm__find');
    expect(names).toContain(SUBMIT_ANALYSIS);
    expect(names).not.toContain('save_dashboard');
    expect(p.refuses('save_dashboard')).toMatch(/only reads/);
    expect(p).toMatchObject({ deliver: SUBMIT_ANALYSIS, evidence: true, warnOnSteps: true, budgetNotice: 'budget', audit: 'ai.analysis' });
  });

  it('let a request to build use everything, within its own budget, and the wizard’s plan only read', () => {
    expect(profileFor('build')).toMatchObject({ id: 'build', deliver: null, warnOnSteps: false, budgetNotice: 'turn_budget', budget: BUILD_BUDGET });
    expect(profileFor('build').refuses('save_dashboard')).toBeNull();
    const plan = profileFor('create', 'plan');
    expect(plan).toMatchObject({ id: 'plan', deliver: SUBMIT_PLAN, apps: false });
    expect(plan.refuses('save_dashboard')).toMatch(/not available in the plan step/);
    expect(plan.refuses('get_dashboard_guide')).toBeNull();
    expect(profileFor('create', 'build')).toMatchObject({ deliver: null, apps: false });
  });
});
