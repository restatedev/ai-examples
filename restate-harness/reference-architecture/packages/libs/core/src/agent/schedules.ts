// Durable schedules and their timer lifecycle.
//
// Each schedule stores the invocation ID of its next delayed `Agent.fire`.
// Replacing, cancelling or advancing a schedule replaces that ID, so a stale
// or duplicate firing finds a mismatch and does nothing. Because firing and
// cancellation share Agent's exclusive lock, a cancel either lands before the
// firing (which is then stale) or after its delivery; it never races it.

import type {ScheduledMessage} from "@restate-agents/types";
import {AgentDefinition} from "@restate-agents/types/services";
import {rpc} from "@restatedev/restate-sdk";
import * as restate from "@restatedev/restate-sdk-gen";

import {listState, objectKey} from "../state.js";
import {
  type AgentHandlers,
  conflict,
  isDeleted,
  readMetadata,
  requireLive,
} from "./guards.js";
import * as notifications from "./notifications.js";
import {hasMessageFrom, isActive, route} from "./turns.js";

/** A turn's call is accepted only while it is the running turn. */
function* requireRunningTurn(turnId: string | undefined) {
  if (turnId !== undefined && !(yield* isActive(turnId)))
    throw conflict("Only the running turn can change schedules");
}

type StoredSchedule = ScheduledMessage & {timerId: string};

const schedules = listState<StoredSchedule>("schedules");
const MAX_SCHEDULES = 32;

export const handlers: AgentHandlers<
  "createSchedule" | "cancelSchedule" | "schedules" | "fire"
> = {
  // Model-created schedules outlive their turn, so a turn's call is accepted
  // only while that turn runs and is not being interrupted. Direct callers
  // (the UI) omit `turnId`.
  *createSchedule({turnId, ...spec}) {
    yield* requireLive();
    yield* requireRunningTurn(turnId);
    if ((yield* readMetadata()).parentAgentId)
      return {accepted: false, error: "Sub-agents cannot schedule messages"};

    const all = yield* schedules.get();
    const index = all.findIndex((s) => s.scheduleId === spec.scheduleId);
    if (index < 0 && all.length >= MAX_SCHEDULES)
      return {
        accepted: false,
        error: `schedules are limited to ${MAX_SCHEDULES} entries`,
      };
    if (index >= 0) restate.invocation(all[index].timerId).cancel();
    const timer = yield* createTimer(spec.scheduleId, spec.delaySeconds);
    const schedule: ScheduledMessage = {
      scheduleId: spec.scheduleId,
      message: spec.message,
      repeatEverySeconds: spec.repeatEverySeconds,
      whenBusy: spec.whenBusy,
      nextRunAt: timer.nextRunAt,
    };
    const stored = {...schedule, timerId: timer.id};
    yield* write(index < 0 ? [...all, stored] : all.with(index, stored));
    return {accepted: true, replaced: index >= 0, schedule};
  },

  *cancelSchedule({turnId, scheduleId}) {
    yield* requireLive();
    yield* requireRunningTurn(turnId);
    const all = yield* schedules.get();
    const removed = all.find((s) => s.scheduleId === scheduleId);
    if (removed) {
      restate.invocation(removed.timerId).cancel();
      yield* write(all.filter((s) => s !== removed));
    }
    return {accepted: true, cancelled: removed !== undefined};
  },

  *schedules() {
    return (yield* schedules.get()).map(toPublic);
  },

  /**
   * A schedule's delayed timer. A stale or duplicate firing is ignored. A due
   * one-shot is removed and a recurrence gets its next timer before the
   * message routes like any external delivery.
   */
  *fire({scheduleId}) {
    if (yield* isDeleted()) return;
    const all = yield* schedules.get();
    const index = all.findIndex((s) => s.scheduleId === scheduleId);
    const schedule = all[index];
    if (schedule?.timerId !== restate.handlerRequest().id) return;
    if (schedule.repeatEverySeconds === null) {
      yield* write(all.toSpliced(index, 1));
    } else {
      const timer = yield* createTimer(scheduleId, schedule.repeatEverySeconds);
      yield* write(
        all.with(index, {
          ...schedule,
          nextRunAt: timer.nextRunAt,
          timerId: timer.id,
        }),
      );
    }
    // A firing never stacks: while this schedule's last message is queued or
    // part of the running turn, it is skipped. Otherwise an `interrupt`
    // schedule would interrupt every turn it started itself.
    const source = {kind: "schedule" as const, id: scheduleId};
    if (yield* hasMessageFrom(source)) return;
    yield* route(schedule.message, source, schedule.whenBusy);
  },
};

/** Cancels every timer and forgets every schedule. */
export function* clearAll(): restate.Operation<void> {
  const all = yield* schedules.get();
  for (const schedule of all) restate.invocation(schedule.timerId).cancel();
  if (all.length > 0) yield* write([]);
}

function* write(all: StoredSchedule[]): restate.Operation<void> {
  schedules.set(all);
  yield* notifications.publish("schedules");
}

function* createTimer(
  scheduleId: string,
  delaySeconds: number,
): restate.Operation<{id: string; nextRunAt: number}> {
  const delay = delaySeconds * 1_000;
  const nextRunAt = (yield* restate.date().now()) + delay;
  const timer = yield* restate
    .sendClient(AgentDefinition, objectKey())
    .fire({scheduleId}, rpc.sendOpts({delay}));
  return {id: timer.id, nextRunAt};
}

function toPublic({
  timerId: _timerId,
  ...schedule
}: StoredSchedule): ScheduledMessage {
  return schedule;
}
