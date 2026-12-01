"use client";

import {useEffect, useMemo} from "react";

import {AgentNavigation} from "./agent-navigation";
import {ChildControls, Composer} from "./composer";
import {Inspector} from "./inspector";
import {useOutbox} from "./outbox";
import {ConnectionHeader, StatusStrip} from "./status";
import {Toasts, useToasts} from "./toasts";
import {Transcript} from "./transcript";
import {transcriptRows} from "./transcript-entries";
import {isRunning} from "./turn-state";
import {useAgent} from "./use-agent";

/** One agent's conversation page. The page remounts it per agent ID. */
export function App({initialAgentId}: {initialAgentId: string}) {
  const {toasts, notify} = useToasts();
  const agent = useAgent(initialAgentId, notify);
  const agentName = agent.metadata?.name ?? initialAgentId;
  // A sub-agent's profile is set by its parent.
  const readOnly = Boolean(agent.metadata?.parentAgentId);
  const busy = isRunning(agent.activity);
  const rows = useMemo(
    () => transcriptRows(agent.messages, agent.turns),
    [agent.messages, agent.turns],
  );
  const {pending, outbox} = useOutbox(rows, agent.nextIndex);

  useEffect(() => {
    document.title = `Restate Agent · ${initialAgentId}`;
  }, [initialAgentId]);

  return (
    <div className="app-shell">
      <ConnectionHeader
        connected={agent.connected}
        name={agentName}
        error={agent.connectionError}
        messageCount={agent.messages.length}
      >
        <AgentNavigation
          agentId={initialAgentId}
          metadata={agent.metadata}
          childAgents={agent.children}
        />
      </ConnectionHeader>
      <main className="workspace" data-readonly={readOnly}>
        <section className="conversation-pane" aria-label="Conversation">
          <div className="transcript-frame">
            <Transcript rows={rows} pending={pending} busy={busy} />
          </div>
          {readOnly ? (
            <ChildControls
              client={agent.client}
              notify={notify}
              busy={busy}
              status={
                <StatusStrip
                  activity={agent.activity}
                  messages={agent.messages}
                  turns={agent.turns}
                />
              }
              awaitingApproval={agent.approvals.length > 0}
            />
          ) : (
            <Composer
              client={agent.client}
              notify={notify}
              busy={busy}
              status={
                <StatusStrip
                  activity={agent.activity}
                  messages={agent.messages}
                  turns={agent.turns}
                />
              }
              outbox={outbox}
              onTurnStarted={() => {}}
            />
          )}
        </section>
        <Inspector
          readOnly={readOnly}
          approvals={agent.approvals}
          client={agent.client}
          notify={notify}
          profile={agent.profile}
          schedules={agent.schedules}
          saveProfile={agent.saveProfile}
        />
      </main>
      <Toasts toasts={toasts} />
    </div>
  );
}
