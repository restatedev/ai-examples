// The transcript's rows, from the Restate Harness messages and the turn records.
//
// Restate Harness saves model messages: user input, assistant text with tool calls,
// tool results, and a few runtime notes (steering, background results,
// failures) as user messages with JSON content. The turn records say where
// each turn starts and how it ended. This module turns both into what the
// view shows; it is pure, so it is easy to test.

import type {
  ConversationMessage,
  ToolCall,
  ToolResult,
  TurnRecord,
} from "@restate-agents/types";
import {runtimeNote} from "@restate-agents/types/runtime-notes";

import type {IndexedMessage} from "./agent-client";

/** What happened to one tool call, as far as the history shows. */
export type CallStatus =
  | "running"
  | "pending"
  | "succeeded"
  | "failed"
  | "cancelled";

export type CallRow = {
  call: ToolCall;
  status: CallStatus;
  /** The result's text, for a short preview. */
  output?: string;
};

export type TranscriptRow =
  | {kind: "user"; index: number; text: string; source?: TurnRecord["source"]}
  | {kind: "steer"; index: number; text: string}
  | {
      kind: "answer";
      index: number;
      text: string;
      status?: TurnRecord["status"];
      /** Cut off at the output token limit: the text may be partial. */
      cutOff?: boolean;
    }
  | {
      kind: "step";
      index: number;
      text: string;
      calls: CallRow[];
      cutOff?: boolean;
    }
  | {
      kind: "turn-end";
      turnId: string;
      status: TurnRecord["status"];
      reason?: string;
    };

type Message = ConversationMessage;

export function transcriptRows(
  messages: IndexedMessage[],
  turns: TurnRecord[],
): TranscriptRow[] {
  // Results first: a call's result can arrive several messages later.
  const results = new Map<string, ToolResult>();
  const background = new Map<string, unknown>();
  for (const {message} of messages) {
    if (message.role === "tool") results.set(message.callId, message.result);
    if (message.role === "user") {
      const note = runtimeNote(message.content);
      if (note?.type === "background-tool-result")
        background.set(note.operationId, note.result);
    }
  }
  const startsAt = new Map(turns.map((turn) => [turn.from, turn]));
  const ended = turns.filter(
    ({status}) => status !== "running" && status !== "completed",
  );

  const rows: TranscriptRow[] = [];
  let current: TurnRecord | undefined;
  const closeTurn = (beforeIndex: number) => {
    if (!current) return;
    const end = ended.find(({turnId}) => turnId === current?.turnId);
    if (end && end.from < beforeIndex)
      rows.push({
        kind: "turn-end",
        turnId: end.turnId,
        status: end.status,
        reason: end.reason,
      });
    current = undefined;
  };
  for (const {index, message} of messages) {
    const starting = startsAt.get(index);
    if (starting) {
      closeTurn(index);
      current = starting;
    }
    const row = rowOf(index, message, results, background, starting);
    if (!row) continue;
    // The final answer of a turn that did not complete shows how it ended.
    if (row.kind === "answer" && current && current.status !== "completed")
      row.status = current.status;
    rows.push(row);
  }
  closeTurn(Number.POSITIVE_INFINITY);
  return rows;
}

function rowOf(
  index: number,
  message: Message,
  results: Map<string, ToolResult>,
  background: Map<string, unknown>,
  starting: TurnRecord | undefined,
): TranscriptRow | undefined {
  switch (message.role) {
    case "user": {
      const note = runtimeNote(message.content);
      if (!note)
        return {
          kind: "user",
          index,
          text: message.content,
          ...(starting && starting.source.kind !== "user"
            ? {source: starting.source}
            : {}),
        };
      if (note.type === "steering")
        return {kind: "steer", index, text: note.message};
      // Background results show on their call; failures show as the turn's end.
      return undefined;
    }
    case "assistant": {
      // Restate Harness keeps a reply cut off at the output token limit, marked,
      // and gives its calls failed results without running them.
      const cutOff = message.cutOff ? {cutOff: true} : {};
      if (!message.calls?.length)
        return {kind: "answer", index, text: message.content, ...cutOff};
      return {
        kind: "step",
        index,
        text: message.content,
        calls: message.calls.map((call) =>
          callRow(call, results.get(call.id), background.get(call.id)),
        ),
        ...cutOff,
      };
    }
    case "tool":
      return undefined;
  }
}

function callRow(
  call: ToolCall,
  result: ToolResult | undefined,
  later: unknown,
): CallRow {
  if (!result) return {call, status: "running"};
  if (result.status === "pending") {
    if (later === undefined) return {call, status: "pending"};
    return callRow(call, later as ToolResult, undefined);
  }
  switch (result.status) {
    case "success":
      return {call, status: "succeeded", output: preview(result.output)};
    case "cancelled":
      return {call, status: "cancelled", output: result.message};
    case "denied":
    case "error":
      return {call, status: "failed", output: result.message};
  }
}

function preview(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

/** A tool call's input in one short line. */
export function describeInput(input: unknown): string {
  const text = JSON.stringify(input) ?? "";
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}
