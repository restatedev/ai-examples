// AgentSession holds one agent's conversation and runs its turns. It is a
// Virtual Object with the agent's ID as key: `doTurn` is exclusive, so one
// turn runs at a time, and `history` is shared, so it reads the conversation
// while a turn writes it.
//
// The controller (Agent) decides when a turn starts and sends it here. The
// turn reports its progress and its end back to the controller.

import type {TurnEnd, TurnRecord} from "@restate-agents/types";
import {
  AgentDefinition,
  AgentSessionDefinition,
} from "@restate-agents/types/services";
import * as restate from "@restatedev/restate-sdk-gen";

import {isCancellation} from "../errors.js";
import {executionRetention, noRetention} from "../retention.js";
import {destroySandbox} from "../sandbox/turn.js";
import {objectKey} from "../state.js";
import {
  clearConversation,
  historyPage,
  messageCount,
  recordTurn,
  turnRecords,
} from "./conversation.js";
import {liveTurn} from "./live.js";
import {runTurn} from "./turn.js";

type TurnStart = Pick<TurnRecord, "turnId" | "from" | "source" | "startedAt">;

/** Records how the turn ended and tells the controller, which starts the next one. */
function* reportEnd(record: TurnStart, end: TurnEnd): restate.Operation<void> {
  yield* recordTurn({
    ...record,
    status: end.status,
    ...(end.reason ? {reason: end.reason} : {}),
    endedAt: yield* restate.date().now(),
  });
  const controller = restate.sendClient(AgentDefinition, objectKey());
  yield* controller.turnEnded(end);
  yield* controller.publish("history");
}

export const AgentSession = restate.implement(AgentSessionDefinition, {
  handlers: {
    *history({from, limit}) {
      const page = yield* historyPage(from, limit);
      return {
        messages: page.messages.map((message, i) => ({
          index: from + i,
          message,
        })),
        next: page.next,
        turns: yield* turnRecords(from, Math.max(page.next, from + 1)),
      };
    },

    // Every exit reports to the controller, which clears its running turn only
    // then. `runTurn` returns every ending but cancellation, which lands here.
    *doTurn(request) {
      const turnId = restate.handlerRequest().id;
      const startedAt = yield* restate.date().now();
      const record: TurnStart = {
        turnId,
        from: yield* messageCount(),
        source: request.source,
        startedAt,
      };
      yield* recordTurn({...record, status: "running"});
      const live = liveTurn(turnId, startedAt);
      try {
        const end = yield* runTurn(request, turnId, live);
        yield* reportEnd(record, end);
        return end;
      } catch (error) {
        if (isCancellation(error))
          // Restate Harness saved the steering the run took, so it must not be
          // queued again.
          yield* reportEnd(record, {
            turnId,
            status: "interrupted",
            reason: "The turn was cancelled",
            consumedSteering: live.consumedSteering,
          });
        throw error;
      }
    },

    *retire() {
      yield* destroySandbox();
      clearConversation();
    },
  },
  options: {
    enableLazyState: true,
    handlers: {
      history: {shared: true, ...noRetention},
      doTurn: {ingressPrivate: true, ...executionRetention},
      retire: {ingressPrivate: true, ...noRetention},
    },
  },
});
