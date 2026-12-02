// One turn: a Restate Harness run on the agent's conversation. Everything the
// library does not know about, this file supplies: the turn's tools from the
// profile's grants, its context (the agent's sandbox), its controls (the
// controller's steering and interrupt signals), where approval requests go,
// and where progress is reported. The turn releases its sandbox and MCP
// sessions however it ends.

import type {TurnEnd, TurnRequest} from "@restate-agents/types";
import {AgentDefinition} from "@restate-agents/types/services";
import {
  agent,
  type ApprovalRequest,
  type RunResult,
  type Tool,
} from "@restatedev/harness";
import * as restate from "@restatedev/restate-sdk-gen";

import {agentConfig} from "../agent-config.js";
import {errorMessage, isCancellation} from "../errors.js";
import {
  configuredMcpServers,
  type TurnMcp,
  turnMcpTools,
} from "../integrations/mcp.js";
import {turnRestateTools} from "../integrations/restate-tools.js";
import {repositorySkills} from "../integrations/skills.js";
import {models} from "../model/provider.js";
import {openTurnSandbox} from "../sandbox/turn.js";
import {objectKey} from "../state.js";
import type {TurnContext} from "../tools/context.js";
import {grantedBuiltins} from "../tools/index.js";
import {turnConversation} from "./conversation.js";
import {guardrailHooks} from "./guardrails.js";
import {INTERRUPT_SIGNAL, type LiveTurn, STEERING_SIGNAL} from "./live.js";

/**
 * Runs one turn and returns how it ended. Every ending is a `TurnEnd`, so the
 * controller always learns that the turn is over: an error while setting up,
 * running or cleaning up fails the turn instead of leaving it running. Only
 * cancellation propagates, after cleanup; `doTurn` reports it.
 */
export function* runTurn(
  request: TurnRequest,
  turnId: string,
  live: LiveTurn,
): restate.Operation<TurnEnd> {
  const agentId = objectKey();
  const context: TurnContext = {
    agentId,
    turnId,
    sandbox: openTurnSandbox(agentId),
    callbacks: new Map(),
  };
  let mcp: TurnMcp | undefined;
  let end: TurnEnd;
  try {
    const builtins = grantedBuiltins(
      request,
      request.parentAgentId !== undefined,
    );
    mcp = yield* turnMcpTools(request.tools, yield* configuredMcpServers());
    const restateTools = yield* turnRestateTools(request.tools, [
      ...Object.keys(builtins),
      ...Object.keys(mcp.tools),
    ]);
    const tools: Record<string, Tool<TurnContext>> = {
      ...builtins,
      ...mcp.tools,
      ...restateTools.tools,
    };
    const result = yield* turnAgent(request, [
      ...mcp.warnings,
      ...restateTools.warnings,
    ]).run(request.message, {
      conversation: turnConversation(),
      steeringSignal: STEERING_SIGNAL,
      interruptSignal: INTERRUPT_SIGNAL,
      context,
      tools,
      onApproval: publishApproval(turnId),
      onProgress: live.onProgress,
    });
    end = turnEnd(turnId, result, live.consumedSteering);
  } catch (error) {
    // Restate Harness already saved what the run recorded, cancelled or not.
    if (isCancellation(error)) {
      yield* release(context, mcp);
      throw error;
    }
    end = failed(turnId, errorMessage(error), live);
  }
  const problem = yield* release(context, mcp);
  return problem
    ? failed(turnId, `Turn cleanup failed: ${problem}`, live)
    : end;
}

/** Releases the turn's sandbox and MCP sessions; returns why that failed, if it did. */
function* release(
  context: TurnContext,
  mcp: TurnMcp | undefined,
): restate.Operation<string | undefined> {
  try {
    if (mcp) yield* mcp.close();
    yield* context.sandbox.release();
    return undefined;
  } catch (error) {
    if (isCancellation(error)) throw error;
    return errorMessage(error);
  }
}

function failed(turnId: string, reason: string, live: LiveTurn): TurnEnd {
  return {
    turnId,
    status: "failed",
    reason,
    consumedSteering: live.consumedSteering,
  };
}

/** Skills every agent may load, from SKILLS_REPOSITORY. */
const skills = repositorySkills();

/** The agent for one turn, from the agent's profile at the turn's start. */
function turnAgent(request: TurnRequest, warnings: string[]) {
  return agent<TurnContext>({
    name: "agent",
    model: models.agent,
    instructions: instructions(request, warnings),
    ...(skills ? {skills} : {}),
    maxSteps: agentConfig.limits.maxSteps,
    maxToolCalls: agentConfig.limits.maxToolCalls,
    ...(agentConfig.limits.maxOutputTokens
      ? {maxOutputTokens: agentConfig.limits.maxOutputTokens}
      : {}),
    contextWindow: agentConfig.context.windowTokens,
    compaction: {
      model: models.compactor,
      maxTokens: agentConfig.context.compactAtTokens,
    },
    ...guardrailHooks(request.guardrails),
  });
}

function instructions(request: TurnRequest, warnings: string[]): string {
  const sections = [
    agentConfig.instructions,
    `Your name is ${JSON.stringify(request.agentName)}. It names you, not the user.`,
  ];
  if (request.memoryCount > 0)
    sections.push(
      `You have ${request.memoryCount} saved memories from earlier turns. When a request may depend on earlier work, decisions or preferences, find them with searchMemories.`,
    );
  if (warnings.length > 0)
    sections.push(
      `Some integrations are unavailable this turn:\n- ${warnings.join("\n- ")}`,
    );
  if (request.instructions)
    sections.push(
      `[Persistent instructions from the user, for every turn]\n${request.instructions}`,
    );
  return sections.join("\n\n");
}

/** Publishes an approval request to the controller, which shows it and resolves it. */
function publishApproval(turnId: string) {
  return function* (request: ApprovalRequest): restate.Operation<void> {
    const details = request.details;
    const guardrailId =
      typeof details === "object" &&
      details !== null &&
      "guardrailId" in details
        ? String(details.guardrailId)
        : undefined;
    yield* restate.client(AgentDefinition, objectKey()).requestApproval({
      approvalId: request.signalName,
      turnId,
      toolName: request.call.name,
      input: request.call.input,
      ...(request.question ? {question: request.question} : {}),
      ...(guardrailId ? {guardrailId} : {}),
      requestedAt: yield* restate.date().now(),
      invocationId: request.invocationId,
      signalName: request.signalName,
    });
  };
}

function turnEnd(
  turnId: string,
  result: RunResult<string>,
  consumedSteering: string[],
): TurnEnd {
  switch (result.status) {
    case "completed":
      return {
        turnId,
        status: "completed",
        output: result.output,
        consumedSteering,
      };
    case "interrupted":
      return {
        turnId,
        status: "interrupted",
        reason: result.reason,
        ...(result.output ? {output: result.output} : {}),
        consumedSteering,
      };
    case "stopped":
      return {
        turnId,
        status: "stopped",
        reason:
          result.reason === "max_steps"
            ? `The turn reached its limit of ${agentConfig.limits.maxSteps} steps`
            : `The turn reached its limit of ${agentConfig.limits.maxToolCalls} tool calls`,
        ...(result.output ? {output: result.output} : {}),
        consumedSteering,
      };
  }
}
