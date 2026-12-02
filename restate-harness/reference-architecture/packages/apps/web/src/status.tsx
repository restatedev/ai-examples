import type {AgentActivity, TurnRecord} from "@restate-agents/types";
import {Activity, GitBranch, Sparkles} from "lucide-react";
import type {ReactNode} from "react";

import type {IndexedMessage} from "./agent-client";
import {shortTurn} from "./format";
import {describeActivity, runningCalls} from "./turn-state";

function connectionLabel(connected: boolean, error?: string) {
  if (connected) {
    return "Live";
  }
  return error ? "Offline" : "Connecting";
}

/**
 * The one-line top bar: agent name, agent navigation (as children), the
 * number of saved messages and whether the long poll is connected.
 */
export function ConnectionHeader({
  name,
  connected,
  error,
  messageCount,
  children,
}: {
  name: string;
  connected: boolean;
  error?: string;
  messageCount: number;
  children?: ReactNode;
}) {
  const label = connectionLabel(connected, error);
  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          <GitBranch aria-hidden="true" />
        </div>
        <div className="brand-copy">
          <h1 title={name}>{name}</h1>
          <span>Restate Agent</span>
        </div>
      </div>
      {children}
      <div className="topbar-actions">
        <span
          className="conversation-stat"
          title={`${messageCount} saved messages`}
        >
          <Activity aria-hidden="true" />
          {messageCount}
          <span className="stat-label">saved messages</span>
        </span>
        <span
          className="connection-status"
          data-connected={connected}
          title={error ?? label}
        >
          <span className="connection-dot" />
          {label}
        </span>
      </div>
    </header>
  );
}

/** One line above the composer: idle, or what the running turn is doing. */
export function StatusStrip({
  activity,
  messages,
  turns,
}: {
  activity?: AgentActivity;
  messages: IndexedMessage[];
  turns: TurnRecord[];
}) {
  const queued = activity?.queued.length ?? 0;
  const waiting =
    queued > 0 ? ` · ${queued} queued message${queued === 1 ? "" : "s"}` : "";
  const active = activity?.active;
  if (!active) {
    return (
      <div className="status-strip">
        <span className="idle-dot" />
        <span>Idle</span>
        <span className="status-detail">
          The next ask starts a durable turn.{waiting}
        </span>
      </div>
    );
  }
  const {phase, message} = describeActivity(
    active,
    runningCalls(active, messages, turns),
  );
  return (
    <div className="status-strip running">
      <Sparkles className="thinking-icon" />
      <strong>{phase}</strong>
      <span className="status-detail shimmer">
        {message}
        {waiting}
      </span>
      <span className="status-turn">{shortTurn(active.turnId)}</span>
    </div>
  );
}
