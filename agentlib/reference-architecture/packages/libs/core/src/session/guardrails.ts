// The agent's guardrails: natural-language rules from its profile, checked
// before each tool call by agentlib's `beforeTool` hook. One call to the
// guardrail model, journaled like every model call, judges the call against
// the rules and the recent conversation. It allows the call, denies it with a
// reason the model receives, or asks a human with agentlib's `approve`, which
// waits durably for the decision.

import type {Guardrail} from "@restate-agents/types";
import type {
  AgentOptions,
  JsonValue,
  Message,
  StepRequest,
  ToolCall,
  ToolContext,
} from "@restatedev/agentlib";
import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

import {models} from "../model/provider.js";
import type {TurnContext} from "../tools/context.js";
import {GUARDRAIL_SYSTEM} from "./prompts.js";

/** Calls that act on nothing outside the run, or whose own calls are checked one by one. */
const UNGUARDED = new Set([
  "run_program",
  "search_tools",
  "read_tool_result",
  "load_skill",
  "read_skill_file",
  "humanApproval",
]);

const DecisionSchema = z.object({
  decision: z.enum(["allow", "deny", "require_approval"]),
  guardrailId: z
    .string()
    .nullable()
    .describe("The guardrail that applies, for deny and require_approval."),
  reason: z
    .string()
    .describe("A short reason, shown to the agent and the user."),
  question: z
    .string()
    .nullable()
    .describe("For require_approval: the question to ask the human."),
});
const OUTPUT_SCHEMA = z.toJSONSchema(DecisionSchema, {target: "draft-7"});
// A provider that does not enforce the schema strictly, such as DeepSeek
// through an OpenAI-compatible gateway, may leave out any field but the
// decision itself.
const ReceivedDecisionSchema = DecisionSchema.partial().required({
  decision: true,
});
type Decision = z.infer<typeof ReceivedDecisionSchema>;

type Hooks = Pick<AgentOptions<TurnContext>, "beforeStep" | "beforeTool">;

/** The hooks that enforce `guardrails`, or none when there are none. */
export function guardrailHooks(guardrails: Guardrail[]): Hooks {
  if (guardrails.length === 0) return {};
  // The conversation the latest step saw, as evidence for the judge.
  let recent: readonly Message[] = [];
  return {
    *beforeStep(request: StepRequest) {
      recent = request.messages.slice(-8) as readonly Message[];
    },
    *beforeTool(call, context) {
      if (UNGUARDED.has(call.name)) return;
      const decision = yield* judge(guardrails, recent, call, context);
      if (decision.decision === "allow") return;
      const guardrailId = decision.guardrailId ?? "unknown";
      const reason = decision.reason || "no reason given";
      if (decision.decision === "deny")
        return `Blocked by guardrail ${guardrailId}: ${reason}`;
      const approved = yield* context.approve(
        structuredClone(call.input) as JsonValue,
        {
          question:
            decision.question || decision.reason || `Allow ${call.name}?`,
          details: {guardrailId},
        },
      );
      return approved
        ? undefined
        : `A human rejected this call (guardrail ${guardrailId}): ${reason}`;
    },
  };
}

function* judge(
  guardrails: Guardrail[],
  recent: readonly Message[],
  call: {readonly name: string; readonly input: unknown},
  context: ToolContext<TurnContext>,
): restate.Operation<Decision> {
  const evidence = {
    guardrails,
    recentConversation: recent.map(describeMessage),
    proposedToolCall: {name: call.name, input: call.input},
  };
  const response = yield* models.guardrail({
    instructions: GUARDRAIL_SYSTEM,
    messages: [{role: "user", content: JSON.stringify(evidence)}],
    tools: [],
    outputSchema: OUTPUT_SCHEMA,
    // Reasoning models spend part of this budget before they answer; a
    // smaller one made them fail turns.
    maxOutputTokens: 4_000,
    step: context.step,
  });
  const raw =
    response.type === "final"
      ? (response.output ?? safeJson(response.text))
      : undefined;
  const parsed = ReceivedDecisionSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  // A judge that gives no usable decision asks a human rather than guessing.
  const why =
    response.type === "cut_off"
      ? "its reply was cut off at the output token limit"
      : parsed.error.message;
  restate
    .logger()
    .warn(
      `The guardrail model gave no usable decision for ${call.name}: ${why}`,
    );
  return {
    decision: "require_approval",
    guardrailId: null,
    reason: "The guardrail check gave no usable decision.",
    question: `Allow ${call.name}?`,
  };
}

function describeMessage(message: Message) {
  switch (message.role) {
    case "user":
      return {role: "user", content: message.content.slice(0, 4_000)};
    case "assistant":
      return {
        role: "assistant",
        content: message.content.slice(0, 4_000),
        calls: message.calls?.map(({name, input}: ToolCall) => ({name, input})),
      };
    case "tool":
      return {role: "tool", name: message.name, status: message.result.status};
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
