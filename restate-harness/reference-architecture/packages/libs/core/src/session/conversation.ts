// The agent's conversation is a Restate Harness `Conversation`, in the
// AgentSession object's state. A run saves to it as it goes, so the shared
// `history` handler shows a running turn. This file adds two things around it:
//
// - Each save notifies the controller, so a UI that watches the agent reloads
//   history when it changes.
// - Each turn gets a record: where its messages start and how it ended. The
//   messages say what happened; the record says which turn they belong to.

import type {TurnRecord} from "@restate-agents/types";
import {AgentDefinition} from "@restate-agents/types/services";
import {
  Conversation,
  type ConversationBackend,
  type Message,
} from "@restatedev/harness";
import * as restate from "@restatedev/restate-sdk-gen";

import {listState, objectKey} from "../state.js";

/**
 * The conversation as a turn reads and writes it: a Restate Harness `Conversation`, with a
 * notification to the controller after each save. When a long turn summarizes
 * its context, Restate Harness stores the summary here too (`storeSummary`), and the
 * next turn starts from it.
 */
class NotifyingConversation extends Conversation {
  override *append(
    messages: readonly Message[],
    expectedVersion: number,
  ): restate.Operation<number> {
    const version = yield* super.append(messages, expectedVersion);
    yield* restate.sendClient(AgentDefinition, objectKey()).publish("history");
    return version;
  }
}

export function turnConversation(): ConversationBackend {
  return new NotifyingConversation();
}

/** A page of the full history, for the shared `history` handler. */
export function* historyPage(from: number, limit: number) {
  return yield* new Conversation().page(from, limit);
}

/**
 * The number of messages saved so far: the index the next message gets.
 * Restate Harness keeps it in the conversation's metadata and has no public reader
 * for it yet, so this reads the key `Conversation` uses by default.
 */
export function* messageCount(): restate.Operation<number> {
  return (
    (yield* restate.sharedState().get<{count: number}>("conversation/meta"))
      ?.count ?? 0
  );
}

const MAX_RECORDS = 500;
const records = listState<TurnRecord>("turns");

export function* recordTurn(record: TurnRecord): restate.Operation<void> {
  yield* records.update((all) => {
    const index = all.findIndex(({turnId}) => turnId === record.turnId);
    const next = index < 0 ? [...all, record] : all.with(index, record);
    return next.slice(-MAX_RECORDS);
  });
}

/** The records of turns whose first message is in [from, to). */
export function* turnRecords(
  from: number,
  to: number,
): restate.Operation<TurnRecord[]> {
  return (yield* records.get()).filter(
    (record) => record.from >= from && record.from < to,
  );
}

export function clearConversation(): void {
  // Retiring an agent clears its whole object state, conversation included.
  restate.state().clearAll();
}
