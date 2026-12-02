// What waits for a human. Restate Harness publishes an approval request through the
// run's `onApproval` handler and then waits on a signal of the turn's
// invocation. The controller keeps the requests, so the UI can list them, and
// resolves that signal when a human decides.

import type {Approval, ApprovalRequest} from "@restate-agents/types";
import * as restate from "@restatedev/restate-sdk-gen";

import {listState} from "../state.js";
import type {AgentHandlers} from "./guards.js";
import * as notifications from "./notifications.js";

const requests = listState<ApprovalRequest>("approvals");

export const handlers: AgentHandlers<
  "requestApproval" | "approvals" | "resolveApproval"
> = {
  *requestApproval(request) {
    yield* requests.update((all) =>
      all.some(({approvalId}) => approvalId === request.approvalId)
        ? all
        : [...all, request],
    );
    yield* notifications.publish("approvals");
  },

  *approvals() {
    return (yield* requests.get()).map(toPublic);
  },

  *resolveApproval({approvalId, approved}) {
    const all = yield* requests.get();
    const request = all.find((item) => item.approvalId === approvalId);
    if (!request) return false;
    restate
      .invocation(request.invocationId)
      .signal(request.signalName)
      .resolve(approved);
    requests.set(all.filter((item) => item !== request));
    yield* notifications.publish("approvals");
    return true;
  },
};

/** Withdraws the requests of a turn that ended; nothing waits for them anymore. */
export function* clearTurn(turnId: string): restate.Operation<void> {
  const all = yield* requests.get();
  const kept = all.filter((request) => request.turnId !== turnId);
  if (kept.length === all.length) return;
  requests.set(kept);
  yield* notifications.publish("approvals");
}

export function* clearAll(): restate.Operation<void> {
  if ((yield* requests.get()).length === 0) return;
  requests.clear();
  yield* notifications.publish("approvals");
}

function toPublic({
  invocationId: _invocationId,
  signalName: _signalName,
  ...approval
}: ApprovalRequest): Approval {
  return approval;
}
