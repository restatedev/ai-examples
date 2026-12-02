import type {
  AgentActivity,
  AgentMetadata,
  AgentNotificationSnapshot,
  AgentProfile,
  Approval,
  ChildAgent,
  HistoryPage,
  ScheduledMessage,
} from "@restate-agents/types";

/** Everything the conversation view renders, as one proxy response. */
export type AgentSnapshot = {
  notification: AgentNotificationSnapshot;
  profile: AgentProfile;
  approvals: Approval[];
  schedules: ScheduledMessage[];
  metadata: AgentMetadata;
  children: ChildAgent[];
  activity: AgentActivity;
  history: HistoryPage;
};

/** The new watermark plus only the parts it invalidated. */
export type AgentSnapshotUpdate = Pick<AgentSnapshot, "notification"> &
  Partial<Omit<AgentSnapshot, "notification">>;

/**
 * Where the next history read starts: at the first turn still running, so
 * its record comes back with how it ended, or else after the last message.
 */
export function historyCursor(history: HistoryPage): number {
  const running = history.turns.filter(({status}) => status === "running");
  return Math.min(history.next, ...running.map(({from}) => from));
}

/** Merges a history page read again without losing or duplicating messages. */
export function mergeAgentSnapshot(
  current: AgentSnapshot,
  update: AgentSnapshotUpdate,
): AgentSnapshot {
  if (update.notification.revision < current.notification.revision) {
    return current;
  }
  const history = update.history
    ? mergeHistory(current.history, update.history)
    : current.history;
  return {...current, ...update, history};
}

function mergeHistory(current: HistoryPage, update: HistoryPage): HistoryPage {
  const byIndex = new Map(
    [...current.messages, ...update.messages].map((item) => [item.index, item]),
  );
  const byTurn = new Map(
    [...current.turns, ...update.turns].map((turn) => [turn.turnId, turn]),
  );
  return {
    messages: [...byIndex.values()].sort((a, b) => a.index - b.index),
    next: Math.max(current.next, update.next),
    turns: [...byTurn.values()].sort((a, b) => a.from - b.from),
  };
}
