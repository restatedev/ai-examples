// The running turn: the controller reports its step, the calls that finished,
// and whether it is being stopped. The calls themselves come from the
// history, where Restate Harness saves a batch's calls before they run.

import type {AgentActivity, ToolCall, TurnRecord} from "@restate-agents/types";
import {runtimeNote} from "@restate-agents/types/runtime-notes";

import type {IndexedMessage} from "./agent-client";

type ActiveTurn = NonNullable<AgentActivity["active"]>;

/** Whether a turn is running, and so can be steered or interrupted. */
export function isRunning(activity: AgentActivity | undefined): boolean {
  return Boolean(activity?.active);
}

/**
 * The running turn's calls that are still running: its saved calls without a
 * saved result, except the calls the turn reported finished. The run saves a
 * batch's results only with the next batch. A background call gets a pending
 * result at once, and runs until its background result is saved.
 */
export function runningCalls(
  active: ActiveTurn,
  messages: IndexedMessage[],
  turns: TurnRecord[],
): ToolCall[] {
  const from = turns.find(({turnId}) => turnId === active.turnId)?.from;
  if (from === undefined) return [];
  const done = new Set(active.finished);
  const calls: ToolCall[] = [];
  for (const {index, message} of messages) {
    if (index < from) continue;
    if (message.role === "assistant") calls.push(...(message.calls ?? []));
    if (message.role === "tool" && message.result.status !== "pending")
      done.add(message.callId);
    if (message.role === "user") {
      const note = runtimeNote(message.content);
      if (note?.type === "background-tool-result") done.add(note.operationId);
    }
  }
  return calls.filter(({id}) => !done.has(id));
}

/** A short phase and line for the status strip. */
export function describeActivity(active: ActiveTurn, running: ToolCall[]) {
  if (active.interrupting)
    return {phase: "stopping", message: "Wrapping up the interrupted turn"};
  if (running.length > 0) {
    const names = [...new Set(running.map(({name}) => name))];
    return {phase: "tools", message: `Running ${names.join(", ")}`};
  }
  if (active.step === 0)
    return {phase: "starting", message: "Preparing the turn"};
  return {phase: "thinking", message: `Step ${active.step}`};
}
