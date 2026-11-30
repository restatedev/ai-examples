import type {Approval} from "@restate-agents/types";
import {Check, ShieldCheck, X} from "lucide-react";
import {useState} from "react";

import type {UiAgentClient} from "./agent-client";
import {type Notify, runAction, shortTurn} from "./format";

const DECISIONS = [
  {approved: true, label: "Approve", className: "approve", icon: Check},
  {approved: false, label: "Reject", className: "reject", icon: X},
] as const;

function ApprovalCard({
  approval,
  client,
  notify,
}: {
  approval: Approval;
  client: UiAgentClient;
  notify: Notify;
}) {
  const [resolving, setResolving] = useState(false);
  async function resolve(approved: boolean) {
    setResolving(true);
    await runAction(notify, async () => {
      const delivered = await client.resolveApproval({
        approvalId: approval.approvalId,
        approved,
      });
      if (!delivered) return ["That approval is no longer waiting", true];
      return approved ? "Approved" : "Rejected";
    });
    setResolving(false);
  }
  const source = approval.guardrailId
    ? `Guardrail · ${approval.guardrailId}`
    : "Agent request";
  const input = JSON.stringify(approval.input);
  return (
    <article className="approval-card">
      <div className="card-kicker">
        <ShieldCheck />
        {source}
      </div>
      <h3>{approval.question ?? `Allow ${approval.toolName}?`}</h3>
      <p className="card-meta">
        {approval.toolName}{" "}
        <code>{input.length > 160 ? `${input.slice(0, 160)}…` : input}</code>
      </p>
      <p className="card-meta">turn {shortTurn(approval.turnId)}</p>
      <div className="card-actions">
        {DECISIONS.map(({approved, label, className, icon: Icon}) => (
          <button
            className={`button ${className}`}
            disabled={resolving}
            key={label}
            onClick={() => void resolve(approved)}
            type="button"
          >
            <Icon />
            {label}
          </button>
        ))}
      </div>
    </article>
  );
}

/** Tool calls and guardrails waiting for a human decision. */
export function ApprovalsPanel({
  approvals,
  client,
  notify,
}: {
  approvals: Approval[];
  client: UiAgentClient;
  notify: Notify;
}) {
  if (approvals.length === 0) {
    return (
      <div className="panel-empty">
        <ShieldCheck />
        <strong>No pending approvals</strong>
        <span>
          Human decisions requested by tools and guardrails appear here.
        </span>
      </div>
    );
  }
  return (
    <div className="card-list">
      {approvals.map((approval) => (
        <ApprovalCard
          approval={approval}
          client={client}
          key={approval.approvalId}
          notify={notify}
        />
      ))}
    </div>
  );
}
