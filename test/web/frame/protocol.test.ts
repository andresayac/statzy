import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FROM_FRAME, frameMessageType, TO_FRAME } from '../../../src/shared/frame-protocol';

/**
 * The frame's messages are named once (src/shared/frame-protocol.ts): every
 * one the runtime sends or answers is there, so a new one cannot be added on
 * one side only.
 */
describe('the frame protocol', () => {
  const runtime = readFileSync('web/frame/runtime.ts', 'utf8');
  const sent = new Set([...runtime.matchAll(/\btype: '([a-z-]+)'/g)].map((m) => m[1]!));
  const answered = new Set([...runtime.matchAll(/control\?\.type === '([a-z-]+)'/g)].map((m) => m[1]!));
  // scripts and render come before the control messages, in their own branches.
  answered.add('scripts');
  answered.add('render');

  it('names every message the runtime sends', () => {
    expect([...sent].filter((t) => !(FROM_FRAME as readonly string[]).includes(t))).toEqual([]);
  });

  it('names every message the runtime answers, and nothing it does not', () => {
    expect([...answered].sort()).toEqual([...TO_FRAME].sort());
  });

  it('tells a message of the protocol from anything else', () => {
    expect(frameMessageType({ type: 'height', height: 3 })).toBe('height');
    expect(frameMessageType({ type: 'navigate' })).toBeNull();
    expect(frameMessageType('ready')).toBeNull();
  });
});
