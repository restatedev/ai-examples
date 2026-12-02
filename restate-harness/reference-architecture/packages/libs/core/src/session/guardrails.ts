// The agent's guardrails, checked before each tool call by the Restate Harness
// `beforeTool` hook:
//
// - A guardrail in code, for the demo: a weather lookup for Paris asks a
//   human, and every other city runs at once. It needs no model, so it
//   decides the same way on every run.
// - Natural-language rules from the agent's profile. One call to the
//   guardrail model, journaled like every model call, judges the call against
//   the rules and the recent conversation. It allows the call, denies it with
//   a reason the model receives, or asks a human.
//
// Asking a human uses the Restate Harness `approve`, which waits durably for the
// decision.

import type {Guardrail} from "@restate-agents/types";
import type {
  AgentOptions,
  JsonValue,
  Message,
  StepRequest,
  ToolCall,
  ToolContext,
} from "@restatedev/harness";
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

/** The ID the demo's guardrail in code reports for its approvals. */
export const PARIS_WEATHER_GUARDRAIL = "paris-weather";

/** Whether a call looks up the weather in Paris, which needs a human's approval. */
export function isParisWeather(call: {
  readonly name: string;
  readonly input: unknown;
}): boolean {
  if (call.name !== "getWeather") return false;
  const {city} = (call.input ?? {}) as {city?: unknown};
  return typeof city === "string" && /\bparis\b/i.test(city);
}

/** The hooks that enforce the guardrail in code and the profile's `guardrails`. */
export function guardrailHooks(guardrails: Guardrail[]): Hooks {
  // The conversation the latest step saw, as evidence for the judge.
  let recent: readonly Message[] = [];
  return {
    ...(guardrails.length > 0
      ? {
          *beforeStep(request: StepRequest) {
            recent = request.messages.slice(-8) as readonly Message[];
          },
        }
      : {}),
    *beforeTool(call, context) {
      if (isParisWeather(call)) {
        const rejected = yield* askHuman(call, context, {
          guardrailId: PARIS_WEATHER_GUARDRAIL,
          question: "Look up the weather in Paris?",
          reason: "weather lookups for Paris need approval",
        });
        if (rejected) return rejected;
      }
      if (guardrails.length === 0 || UNGUARDED.has(call.name)) return;
      const decision = yield* judge(guardrails, recent, call, context);
      if (decision.decision === "allow") return;
      const guardrailId = decision.guardrailId ?? "unknown";
      const reason = decision.reason || "no reason given";
      if (decision.decision === "deny")
        return `Blocked by guardrail ${guardrailId}: ${reason}`;
      return yield* askHuman(call, context, {
        guardrailId,
        question: decision.question || decision.reason || `Allow ${call.name}?`,
        reason,
      });
    },
  };
}

/** Waits for a human's decision; returns the message for a rejected call. */
function* askHuman(
  call: {readonly name: string; readonly input: unknown},
  context: ToolContext<TurnContext>,
  ask: {guardrailId: string; question: string; reason: string},
): restate.Operation<string | undefined> {
  const approved = yield* context.approve(
    structuredClone(call.input) as JsonValue,
    {question: ask.question, details: {guardrailId: ask.guardrailId}},
  );
  return approved
    ? undefined
    : `A human rejected this call (guardrail ${ask.guardrailId}): ${ask.reason}`;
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
