// What the running turn is doing, from the Restate Harness progress events, and the
// signals that reach it. The controller resolves steering and interruption as
// Restate signals on the turn's invocation, and Restate Harness reads them through
// the run's `steeringSignal` and `interruptSignal` options.

import type {ActiveTurn} from "@restate-agents/types";
import {AgentDefinition} from "@restate-agents/types/services";
import type {
  JsonValue,
  ProgressEvent,
  ProgressHandler,
} from "@restatedev/harness";
import * as restate from "@restatedev/restate-sdk-gen";

import {objectKey} from "../state.js";

/**
 * A steering message as the controller sends it, in the Restate Harness steering
 * shape. The `steering` progress event returns its `data` once the run took
 * the message, so the ID tells the controller which messages arrived.
 */
export type SteeringSignal = {message: string; data: {id: string}};

export const STEERING_SIGNAL = "steering";
export const INTERRUPT_SIGNAL = "interrupt";

export type LiveTurn = {
  onProgress: ProgressHandler<unknown>;
  /** The IDs of the steering messages the run took. */
  consumedSteering: string[];
};

/**
 * Reports the turn's progress to the controller. Restate Harness saves a batch's
 * calls before they run, and each save notifies the controller, so a UI
 * already sees which calls run. Their results are saved only with the next
 * batch, so a report adds what the history cannot show yet: the step, whose
 * start means the model is being called, and the calls that finished.
 *
 * A report goes out when a step starts, and when a call finishes while other
 * calls of its batch still run. The batch's last call needs no report of its
 * own: the next step starts right after it, and its report includes the call.
 */
export function liveTurn(turnId: string, startedAt: number): LiveTurn {
  const state: ActiveTurn = {turnId, step: 0, startedAt, finished: []};
  const consumedSteering: string[] = [];
  const running = new Set<string>();
  // The previous step's calls stay listed until the next batch saves their
  // results; older calls have saved results.
  let finishedBefore: string[] = [];
  let finishedNow: string[] = [];
  function* report(): restate.Operation<void> {
    yield* restate
      .sendClient(AgentDefinition, objectKey())
      .turnProgress(structuredClone(state));
  }

  function* onProgress(event: ProgressEvent): restate.Operation<void> {
    switch (event.type) {
      case "step":
        state.step = event.step;
        finishedBefore = finishedNow;
        finishedNow = [];
        state.finished = [...finishedBefore];
        return yield* report();
      case "tool-start":
        running.add(event.callId);
        return;
      case "tool-end":
        running.delete(event.callId);
        finishedNow.push(event.callId);
        state.finished = [...finishedBefore, ...finishedNow];
        if (running.size > 0) yield* report();
        return;
      case "steering":
        consumedSteering.push(steeringId(event.data));
        return;
      default:
        return;
    }
  }
  return {onProgress, consumedSteering};
}

function steeringId(data: JsonValue | undefined): string {
  return typeof data === "object" && data !== null && "id" in data
    ? String(data.id)
    : "";
}
