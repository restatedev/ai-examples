// What every tool of a turn receives as its Restate Harness run context
// (`context.context` in a tool). It is host data: the model never sees it.

import {
  asyncTool,
  type AsyncToolDefinition,
  tool,
  type Tool,
  type ToolDefinition,
} from "@restatedev/harness";
import type * as restate from "@restatedev/restate-sdk-gen";
import type {z} from "zod";

import type {TurnSandbox} from "../sandbox/turn.js";

export type TurnContext = {
  agentId: string;
  /** The AgentSession.doTurn invocation that runs this turn. */
  turnId: string;
  /** The agent's sandbox, provisioned by the first tool that needs it. */
  sandbox: TurnSandbox;
  /** Callbacks created in this turn, by callback ID, for `waitForCallback`. */
  callbacks: Map<string, restate.Future<Uint8Array>>;
};

/** A tool written as a generator, with the turn's context. */
export function turnTool<S extends z.ZodType>(
  definition: ToolDefinition<S, TurnContext>,
): Tool<TurnContext> {
  return tool(definition);
}

/** A tool written as ordinary async code, run as one journaled step. */
export function turnAsyncTool<S extends z.ZodType>(
  definition: AsyncToolDefinition<S, TurnContext>,
): Tool<TurnContext> {
  return asyncTool(definition);
}
