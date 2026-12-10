import { describe, expectTypeOf, it } from 'vitest';
import type { ChatEvent as ServerChatEvent } from '../src/ai/agent.js';
import type { AnalysisAnswer as ServerAnswer, Visual } from '../src/ai/analysis.js';
import type { ChatItem as ServerChatItem, Evidence as ServerEvidence } from '../src/ai/conversations.js';
import type { PlanView, Proposals } from '../src/ai/create.js';
import type { ActionView } from '../src/apps/calls.js';
import type { TouchEdit as ServerTouchEdit } from '../src/dashboards/touch.js';
import type { ImportWarning as ServerImportWarning } from '../src/imports.js';
import type { SourceData as FiguresSource } from '../src/schedules/figures.js';
import type { DataFormat as ServerDataFormat } from '../src/server-plugins.js';
import type { ImportWarning } from '../src/shared/api/admin.js';
import type { AnalysisAnswer, AnalysisVisual, AppAction, ChatEvent, ChatItem, Evidence, Plan, Proposal } from '../src/shared/api/chat.js';
import type { SourceData, TouchEdit } from '../src/shared/api/dashboards.js';
import type { DataFormat } from '../src/shared/api/session.js';

/*
 * The API's contract is written once, in src/shared/api, and both sides use it. Where the server keeps a type of
 * its own (a Zod schema that checks the model's answers, a row with more than it sends), it must still fit the
 * contract: these lines fail the type check (pnpm run typecheck) the day one of them drifts. They do nothing when
 * the tests run.
 */

describe('the wire contract', () => {
  it('what the server sends fits what the web app reads', () => {
    expectTypeOf<ServerChatEvent>().toExtend<ChatEvent>();
    expectTypeOf<ServerChatItem>().toExtend<ChatItem>();
    expectTypeOf<ServerAnswer>().toExtend<AnalysisAnswer>();
    expectTypeOf<Visual>().toExtend<AnalysisVisual>();
    expectTypeOf<ServerEvidence>().toExtend<Evidence>();
    expectTypeOf<PlanView>().toExtend<Plan>();
    expectTypeOf<Proposals>().toExtend<Proposal[]>();
    expectTypeOf<ActionView>().toExtend<AppAction>();
    expectTypeOf<ServerImportWarning>().toExtend<ImportWarning>();
    expectTypeOf<ServerDataFormat>().toExtend<DataFormat>();
  });

  it('what the web app sends is what the server accepts', () => {
    expectTypeOf<TouchEdit>().toExtend<ServerTouchEdit>();
  });

  it('what a page is given is what the server works its figures out from', () => {
    expectTypeOf<SourceData>().toExtend<FiguresSource>();
  });
});
