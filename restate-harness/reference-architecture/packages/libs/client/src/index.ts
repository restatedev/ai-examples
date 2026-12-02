// Client for the Agent protocol over the Restate ingress: one typed method per
// public handler, plus `follow`, the cursor and notification long-poll loop a
// consumer needs to follow a conversation.
//
// The conversation comes from Restate Harness: `follow` yields its messages in order, as
// `Conversation` saves them while a turn runs.
//
// @example
//   const agent = createAgentClient({
//     ingressUrl: "http://localhost:8080",
//     agentId: "demo",
//   });
//   await agent.ask("What is the weather in Berlin?");
//   for await (const {message} of agent.follow()) {
//     if (message.role === "assistant") console.log(message.content);
//   }

import type {
  AgentActivity,
  AgentDelivery,
  AgentMetadata,
  AgentNotificationSnapshot,
  AgentProfile,
  Approval,
  ApprovalResolution,
  AskResult,
  ChildAgent,
  HistoryPage,
  Memory,
  MemoryIndexEntry,
  ProfileUpdate,
  ScheduleCancellationResult,
  ScheduledMessage,
  ScheduleMutationResult,
  ScheduleSpec,
  ToolCatalog,
} from "@restate-agents/types";
import {
  AgentIngressDefinition,
  type AgentIngressHandlers,
  AgentSessionIngressDefinition,
  type AgentSessionIngressHandlers,
} from "@restate-agents/types/targets";
import {
  connect,
  HttpCallError,
  type RetryPolicy,
  rpc,
  serde,
} from "@restatedev/restate-sdk-clients";

export type IndexedMessage = HistoryPage["messages"][number];
export type FollowOptions = {
  /** The index of the first message to yield. Defaults to the beginning. */
  from?: number;
  /** Wait-window length per notification long-poll. */
  timeoutSeconds?: number;
  /** Stops the generator at the next checkpoint when aborted. */
  signal?: AbortSignal;
};

export type AgentClientOptions = {
  /** Restate ingress base URL, e.g. `http://localhost:8080`. */
  ingressUrl: string;
  /** The Agent virtual-object key. */
  agentId: string;
  /** Headers attached to every Restate ingress request. */
  headers?: Record<string, string>;
  /** Retry policy for idempotent ingress calls. Enabled by default. */
  retry?: boolean | RetryPolicy;
};

/** Options for one notification long-poll window. */
export type WatchOptions = {
  /** Reusing a key after a network failure attaches to the parked wait. */
  idempotencyKey?: string;
  signal?: AbortSignal;
};

/**
 * Typed operations on one agent through Restate ingress.
 *
 * Every method maps to one public handler of `Agent` or `AgentSession` for
 * this client's agent ID, except
 * `follow`, which combines `history` and `watch` into a stream.
 * Rejected calls throw {@link AgentClientError}.
 */
export interface AgentClient {
  // ---- conversation ----

  /** Starts a turn when the agent is idle, or queues the message for the next turn. */
  ask(message: string): Promise<AskResult>;

  /**
   * Adds a message to the running turn, which reads it before its next step,
   * without stopping running work. With no turn running, it starts one.
   *
   * @returns whether a running turn received it. When no turn is running, the
   * agent handles the message like `ask` and this returns false.
   */
  steer(message: string): Promise<boolean>;

  /**
   * Stops the running turn: running work is cancelled and the model writes a
   * short summary. A `message` is queued in the same call as the request for
   * the next turn. @returns whether a turn was running.
   */
  interrupt(reason: string, message?: string): Promise<boolean>;

  /** A message from another system, with what it does when a turn is running. */
  deliver(delivery: AgentDelivery): Promise<void>;

  /** The running turn, its step and running tools, and the queued messages. */
  activity(): Promise<AgentActivity>;

  /** Up to `limit` messages from index `from`, with the records of the turns they start. */
  history(from?: number, limit?: number): Promise<HistoryPage>;

  /** Returns the agent's current notification watermarks. */
  notifications(): Promise<AgentNotificationSnapshot>;

  /**
   * Waits up to `timeoutSeconds` for a notification revision newer than
   * `afterRevision`, then returns the current watermarks.
   */
  watch(
    afterRevision: number,
    timeoutSeconds: number,
    options?: WatchOptions,
  ): Promise<AgentNotificationSnapshot>;

  /**
   * Yields the conversation's messages in order until `signal` aborts,
   * waiting for notifications whenever the cursor is caught up.
   */
  follow(options?: FollowOptions): AsyncGenerator<IndexedMessage, void, void>;

  // ---- profile ----

  /** Instructions, guardrails, tool grants and the memory index the next turn will snapshot. */
  profile(): Promise<AgentProfile>;

  /**
   * Changes the profile for future turns. Each given field is replaced whole;
   * `instructions: null` and `guardrails: []` clear them.
   */
  updateProfile(update: ProfileUpdate): Promise<void>;

  /** Memory index entries matching `query`, best first; no content. */
  searchMemories(query: string): Promise<MemoryIndexEntry[]>;

  /** Full memories for index IDs; unknown IDs are left out. */
  readMemories(ids: string[]): Promise<Memory[]>;

  /** Deletes one memory. @returns whether it existed. */
  deleteMemory(id: string): Promise<boolean>;

  /** Every tool this agent could be granted. */
  toolCatalog(): Promise<ToolCatalog>;

  // ---- lifecycle and children ----

  /** The agent's display name and, for a child, its parent. */
  metadata(): Promise<AgentMetadata>;

  /** The agent's direct children. */
  children(): Promise<ChildAgent[]>;

  /**
   * Retires a top-level agent: stops its work, retires its children,
   * schedules and sandbox, and refuses new turns. Idempotent.
   */
  retire(): Promise<void>;

  // ---- schedules ----

  /** The agent's active schedules. */
  schedules(): Promise<ScheduledMessage[]>;

  /** Creates or replaces the schedule named by `spec.scheduleId`. */
  createSchedule(spec: ScheduleSpec): Promise<ScheduleMutationResult>;

  /** Cancels one schedule. Idempotent. */
  cancelSchedule(scheduleId: string): Promise<ScheduleCancellationResult>;

  // ---- human approvals ----

  /** Every tool call or guardrail that waits for a human decision. */
  approvals(): Promise<Approval[]>;

  /**
   * Delivers one human decision to the waiting turn.
   *
   * @returns false when the request is unknown, for example because its turn ended.
   */
  resolveApproval(resolution: ApprovalResolution): Promise<boolean>;
}

/** Failed ingress calls carry the HTTP status and the ingress error text. */
export class AgentClientError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AgentClientError";
  }
}

export function createAgentClient({
  ingressUrl,
  agentId,
  headers,
  retry = true,
}: AgentClientOptions): AgentClient {
  const ingress = connect({
    url: ingressUrl.replace(/\/+$/, ""),
    headers,
    retry,
  });
  const agent = ingress.objectClient<AgentIngressHandlers>(
    AgentIngressDefinition,
    agentId,
  );
  const session = ingress.objectClient<AgentSessionIngressHandlers>(
    AgentSessionIngressDefinition,
    agentId,
  );
  async function invoke<T>(operation: PromiseLike<T>): Promise<T> {
    try {
      return await operation;
    } catch (error) {
      if (!(error instanceof HttpCallError)) {
        throw error;
      }
      let message = error.responseText || error.message;
      try {
        message =
          (JSON.parse(error.responseText) as {message?: string}).message ??
          message;
      } catch {
        // Keep the Restate response text when it is not JSON.
      }
      throw new AgentClientError(error.status, message);
    }
  }

  async function history(from = 0, limit = 100): Promise<HistoryPage> {
    return invoke(session.history({from, limit}));
  }

  async function watch(
    afterRevision: number,
    timeoutSeconds: number,
    options?: WatchOptions,
  ): Promise<AgentNotificationSnapshot> {
    return invoke(
      agent.watch({afterRevision, timeoutSeconds}, rpc.opts(options ?? {})),
    );
  }

  // Handlers without input still need an explicit empty serde.
  const noInput = <T>() => rpc.opts<void, T>({input: serde.empty});

  return {
    ask: (message) => invoke(agent.ask({message})),
    steer: (message) => invoke(agent.steer({message})),
    interrupt: (reason, message) =>
      invoke(agent.interrupt({reason, ...(message ? {message} : {})})),
    deliver: (delivery) => invoke(agent.deliver(delivery)),
    activity: () => invoke(agent.activity(noInput())),
    history,
    notifications: () => invoke(agent.notifications(noInput())),
    watch,

    // Drains the cursor, then parks in one notification wait window per
    // idempotency key and repeats. A network-failed window retries under the
    // same key, attaching to the still-parked invocation instead of stacking
    // a new one.
    async *follow({from = 0, timeoutSeconds = 55, signal} = {}) {
      let cursor = from;
      let revision = 0;
      let windowKey = crypto.randomUUID();
      while (!signal?.aborted) {
        try {
          const page = await history(cursor, 100);
          if (page.messages.length > 0) {
            cursor = page.next;
            yield* page.messages;
            continue;
          }
          const watched = await watch(revision, timeoutSeconds, {
            idempotencyKey: windowKey,
            signal,
          });
          revision = watched.revision;
          windowKey = crypto.randomUUID();
        } catch (error) {
          if (signal?.aborted) return;
          if (error instanceof AgentClientError) throw error;
          // Transient transport failure: back off and retry. The window key
          // is deliberately kept so the retry attaches rather than re-parks.
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
      }
    },

    profile: () => invoke(agent.profile(noInput())),
    updateProfile: (update) => invoke(agent.updateProfile(update)),
    searchMemories: (query) => invoke(agent.searchMemories({query})),
    readMemories: (ids) => invoke(agent.readMemories({ids})),
    deleteMemory: (id) => invoke(agent.deleteMemory({id})),
    toolCatalog: () => invoke(agent.toolCatalog(noInput())),

    metadata: () => invoke(agent.metadata(noInput())),
    children: () => invoke(agent.children(noInput())),
    retire: () => invoke(agent.retire({})),

    schedules: () => invoke(agent.schedules(noInput())),
    createSchedule: (spec) => invoke(agent.createSchedule(spec)),
    cancelSchedule: (scheduleId) => invoke(agent.cancelSchedule({scheduleId})),

    approvals: () => invoke(agent.approvals(noInput())),
    resolveApproval: (resolution) => invoke(agent.resolveApproval(resolution)),
  };
}
