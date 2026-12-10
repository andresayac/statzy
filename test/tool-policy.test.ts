import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SUBMIT_ANALYSIS } from '../src/ai/analysis.js';
import { SUBMIT_PLAN, SUBMIT_PROPOSALS } from '../src/ai/create.js';
import { ANALYSIS_TOOLS, EVIDENCE_TOOLS, PLANNING_TOOLS, RUN_ALONE, TOOL_POLICY } from '../src/ai/tool-policy.js';

/** Every tool the assistant can call has one row of policy, and every row is a tool that exists. */

const registered = [...readFileSync('src/mcp.ts', 'utf8').matchAll(/registerTool\(\s*'(\w+)'/g)].map((m) => m[1]!);
const answers = [SUBMIT_ANALYSIS, SUBMIT_PLAN, SUBMIT_PROPOSALS];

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
