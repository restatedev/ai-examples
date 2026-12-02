// Getting messages to the agent. The controller knows whether a turn is
// running. When none is, a message starts one: it is sent to
// AgentSession.doTurn, and the turn reports back with `turnProgress` and
// `turnEnded`. When one is, a message is queued, steers the running turn, or
// interrupts it, as the caller asks.
//
// Steering is a Restate signal on the turn's invocation, which Restate Harness reads
// between steps. A steering message can arrive just as a turn ends, too late
// for it to take. The turn reports the IDs of the messages it took, and the
// controller queues the others for the next turn, so none is lost.

import {
  type ActiveTurn,
  type AskResult,
  type MessageSource,
  type QueuedMessage,
  type TurnEnd,
  type WhenBusy,
} from "@restate-agents/types";
import {AgentSessionDefinition} from "@restate-agents/types/services";
import * as restate from "@restatedev/restate-sdk-gen";

import {
  INTERRUPT_SIGNAL,
  STEERING_SIGNAL,
  type SteeringSignal,
} from "../session/live.js";
import {listState, objectKey} from "../state.js";
import * as approvals from "./approvals.js";
import {
  type AgentHandlers,
  readMetadata,
  requireLive,
  requireTopLevel,
  forbidden,
  tooManyRequests,
} from "./guards.js";
import * as notifications from "./notifications.js";
import * as profile from "./profile.js";

/** A steering message sent to the running turn, with where it came from. */
type Steering = QueuedMessage;

type Running = {
  turnId: string;
  activity: ActiveTurn;
  /** Where the message that started the turn came from. */
  source: MessageSource;
  /** Steering sent to the turn that it has not confirmed yet. */
  steering: Steering[];
  /** Resolved with the turn's end, for a parent agent waiting on this task. */
  replyTo?: string;
};

type Queued = QueuedMessage & {replyTo?: string};

const ACTIVE = "active";
const queue = listState<Queued>("queued");
const MAX_QUEUED = 32;
const MAX_STEERING = 32;
const READ_ONLY =
  "A sub-agent's conversation is read-only: only its parent gives it tasks";

export const handlers: AgentHandlers<
  | "ask"
  | "steer"
  | "interrupt"
  | "deliver"
  | "delegate"
  | "activity"
  | "turnProgress"
  | "turnEnded"
> = {
  *ask({message}) {
    yield* requireTopLevel(READ_ONLY);
    return yield* route(message, {kind: "user"}, "queue");
  },

  *steer({message}) {
    yield* requireTopLevel(READ_ONLY);
    const running = yield* active();
    if (!running || running.activity.interrupting) {
      yield* route(message, {kind: "user"}, "queue");
      return false;
    }
    yield* steer(running, message, {kind: "user"});
    return true;
  },

  // The user may stop a child's turn, but not replace it: its conversation is
  // read-only. A replacement waits in the queue, so it starts as soon as the
  // interrupted turn ends.
  *interrupt({reason, message}) {
    if (message !== undefined) yield* requireTopLevel(READ_ONLY);
    const running = yield* active();
    if (!running) return false;
    const sent = !running.activity.interrupting;
    if (sent) yield* interrupt(running, reason);
    if (message !== undefined) yield* enqueue(message, {kind: "user"});
    return sent || message !== undefined;
  },

  *deliver({source, sourceId, message, whenBusy}) {
    yield* requireTopLevel("A sub-agent receives tasks only from its parent");
    yield* route(message, {kind: "delivery", id: sourceId ?? source}, whenBusy);
  },

  *delegate({parentAgentId, message, replyTo}) {
    yield* requireLive();
    if ((yield* readMetadata()).parentAgentId !== parentAgentId)
      throw forbidden("Only the parent agent can delegate to this agent");
    yield* route(
      message,
      {kind: "parent", id: parentAgentId},
      "queue",
      replyTo,
    );
  },

  *activity() {
    const running = yield* active();
    return {
      active: running?.activity ?? null,
      queued: (yield* queue.get()).map(
        ({replyTo: _replyTo, ...queued}) => queued,
      ),
    };
  },

  *turnProgress(progress) {
    const running = yield* active();
    if (running?.turnId !== progress.turnId) return;
    running.activity = {
      ...progress,
      interrupting: running.activity.interrupting,
    };
    restate.state().set(ACTIVE, running);
    yield* notifications.publish("activity");
  },

  *turnEnded(end) {
    const running = yield* active();
    if (running?.turnId !== end.turnId) return;
    restate.state().clear(ACTIVE);
    yield* approvals.clearTurn(end.turnId);
    if (running.replyTo)
      restate.resolveAwakeable<TurnEnd>(running.replyTo, end);
    // Steering the turn did not take opens the next turns, ahead of the queue.
    const taken = new Set(end.consumedSteering);
    const missed = running.steering.filter(({id}) => !taken.has(id));
    if (missed.length > 0) yield* queue.update((all) => [...missed, ...all]);
    yield* startNext();
    yield* notifications.publish("activity");
  },
};

/** Whether `turnId` is the running turn, and it is not being interrupted. */
export function* isActive(turnId: string): restate.Operation<boolean> {
  const running = yield* active();
  return running?.turnId === turnId && !running.activity.interrupting;
}

/**
 * Whether a message from `source` is queued or part of the running turn. A
 * recurring schedule checks this before it routes a message: without it, a
 * schedule that fires faster than the agent works fills the queue, or
 * interrupts every turn it started itself.
 */
export function* hasMessageFrom(
  source: MessageSource,
): restate.Operation<boolean> {
  const from = (message: {source: MessageSource}) =>
    message.source.kind === source.kind && message.source.id === source.id;
  const running = yield* active();
  if (running && (from(running) || running.steering.some(from))) return true;
  return (yield* queue.get()).some(from);
}

/** Interrupts the running turn, if there is one, and forgets the queue. */
export function* stopAll(reason: string): restate.Operation<void> {
  queue.clear();
  const running = yield* active();
  if (running && !running.activity.interrupting)
    yield* interrupt(running, reason);
}

/** Routes a message: it starts a turn, or does what `whenBusy` says to the running one. */
export function* route(
  message: string,
  source: MessageSource,
  whenBusy: WhenBusy,
  replyTo?: string,
): restate.Operation<AskResult> {
  const running = yield* active();
  if (!running) {
    const turnId = yield* start({id: yield* newId(), message, source, replyTo});
    return {decision: "start", turnId};
  }
  if (whenBusy === "steer" && !running.activity.interrupting && !replyTo) {
    yield* steer(running, message, source);
    return {decision: "queue", position: 0};
  }
  if (whenBusy === "interrupt" && !running.activity.interrupting)
    yield* interrupt(
      running,
      `A new message from ${source.kind} replaces this turn`,
    );
  return {
    decision: "queue",
    position: yield* enqueue(message, source, replyTo),
  };
}

/** Adds a message to the end of the queue; returns its position. */
function* enqueue(
  message: string,
  source: MessageSource,
  replyTo?: string,
): restate.Operation<number> {
  const queued = yield* queue.get();
  if (queued.length >= MAX_QUEUED)
    throw tooManyRequests(`At most ${MAX_QUEUED} messages can wait for a turn`);
  const id = yield* newId();
  queue.set([...queued, {id, message, source, ...(replyTo ? {replyTo} : {})}]);
  yield* notifications.publish("activity");
  return queued.length + 1;
}

function* active(): restate.Operation<Running | undefined> {
  return (yield* restate.sharedState().get<Running>(ACTIVE)) ?? undefined;
}

function* newId(): restate.Operation<string> {
  return restate.rand().uuidv4().slice(0, 8);
}

function* steer(
  running: Running,
  message: string,
  source: MessageSource,
): restate.Operation<void> {
  if (running.steering.length >= MAX_STEERING)
    throw tooManyRequests(
      `The running turn already received ${MAX_STEERING} steering messages`,
    );
  const id = yield* newId();
  const signal: SteeringSignal = {message, data: {id}};
  restate.invocation(running.turnId).signal(STEERING_SIGNAL).resolve(signal);
  running.steering.push({id, message, source});
  restate.state().set(ACTIVE, running);
  yield* notifications.publish("activity");
}

function* interrupt(running: Running, reason: string): restate.Operation<void> {
  restate.invocation(running.turnId).signal(INTERRUPT_SIGNAL).resolve(reason);
  running.activity = {...running.activity, interrupting: true};
  restate.state().set(ACTIVE, running);
  yield* notifications.publish("activity");
}

function* startNext(): restate.Operation<void> {
  const [next, ...rest] = yield* queue.get();
  if (!next) return;
  queue.set(rest);
  yield* start(next);
}

/** Starts a turn with a snapshot of the agent's profile. */
function* start(message: Queued): restate.Operation<string> {
  const {memories, ...config} = yield* profile.read();
  const metadata = yield* readMetadata();
  // An agent created by its first message keeps the default metadata.
  if (!(yield* restate.state().get("metadata")))
    restate.state().set("metadata", metadata);
  const started = yield* restate
    .sendClient(AgentSessionDefinition, objectKey())
    .doTurn({
      ...config,
      message: message.message,
      source: message.source,
      agentName: metadata.name,
      ...(metadata.parentAgentId
        ? {parentAgentId: metadata.parentAgentId}
        : {}),
      memoryCount: memories.length,
    });
  const running: Running = {
    turnId: started.id,
    activity: {
      turnId: started.id,
      step: 0,
      startedAt: yield* restate.date().now(),
      finished: [],
    },
    source: message.source,
    steering: [],
    ...(message.replyTo ? {replyTo: message.replyTo} : {}),
  };
  restate.state().set(ACTIVE, running);
  yield* notifications.publish("activity");
  return started.id;
}
