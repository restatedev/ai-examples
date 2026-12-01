import type {AgentClient} from "@restate-agents/client";

import type {AgentSnapshot, AgentSnapshotUpdate} from "../agent-snapshot";

type SnapshotClient = Pick<
  AgentClient,
  | "notifications"
  | "watch"
  | "profile"
  | "approvals"
  | "schedules"
  | "metadata"
  | "children"
  | "activity"
  | "history"
>;

/** Loads the conversation view from the agent's handlers. */
export async function loadAgentSnapshot(
  client: SnapshotClient,
  signal: AbortSignal,
): Promise<AgentSnapshot> {
  signal.throwIfAborted();
  // Read the watermark BEFORE the data: a change while loading must still
  // wake the browser's first watch. This is not an atomic snapshot.
  const notification = await client.notifications();
  signal.throwIfAborted();
  const [profile, approvals, schedules, metadata, children, activity, history] =
    await Promise.all([
      client.profile(),
      client.approvals(),
      client.schedules(),
      client.metadata(),
      client.children(),
      client.activity(),
      readHistory(client, signal, 0),
    ]);
  signal.throwIfAborted();
  return {
    notification,
    profile,
    approvals,
    schedules,
    metadata,
    children,
    activity,
    history,
  };
}

/** Waits once, then reads only what changed since the browser's watermark. */
export async function syncAgentSnapshot(
  client: SnapshotClient,
  since: AgentSnapshot["notification"],
  from: number,
  options: {signal: AbortSignal; idempotencyKey?: string},
): Promise<AgentSnapshotUpdate> {
  options.signal.throwIfAborted();
  const notification = await client.watch(since.revision, 25, options);
  options.signal.throwIfAborted();
  const result: AgentSnapshotUpdate = {notification};
  const changed = (topic: keyof typeof since.versions) =>
    notification.versions[topic] !== since.versions[topic];
  const reads: Promise<void>[] = [];
  // A profile change can also change the children and the display name.
  if (changed("profile"))
    reads.push(
      Promise.all([
        client.profile(),
        client.children(),
        client.metadata(),
      ]).then(([profile, children, metadata]) => {
        Object.assign(result, {profile, children, metadata});
      }),
    );
  if (changed("approvals"))
    reads.push(
      client
        .approvals()
        .then((approvals) => void (result.approvals = approvals)),
    );
  if (changed("schedules"))
    reads.push(
      client
        .schedules()
        .then((schedules) => void (result.schedules = schedules)),
    );
  if (changed("activity"))
    reads.push(
      client.activity().then((activity) => void (result.activity = activity)),
    );
  if (changed("history"))
    reads.push(
      readHistory(client, options.signal, from).then(
        (history) => void (result.history = history),
      ),
    );
  await Promise.all(reads);
  options.signal.throwIfAborted();
  return result;
}

async function readHistory(
  client: SnapshotClient,
  signal: AbortSignal,
  from: number,
): Promise<AgentSnapshot["history"]> {
  const history: AgentSnapshot["history"] = {
    messages: [],
    next: from,
    turns: [],
  };
  while (true) {
    signal.throwIfAborted();
    const page = await client.history(history.next, 100);
    history.messages.push(...page.messages);
    history.turns.push(...page.turns);
    if (page.messages.length < 100) return {...history, next: page.next};
    history.next = page.next;
  }
}
