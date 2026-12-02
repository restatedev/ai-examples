import type {TurnRecord} from "@restate-agents/types";
import {
  Ban,
  Bot,
  Check,
  ChevronRight,
  Clock3,
  GitBranch,
  Hourglass,
  Play,
  Sparkles,
  UserRound,
  Wrench,
  X,
} from "lucide-react";
import {useState} from "react";

import {Bubble, BubbleContent} from "./components/ui/bubble";
import {Marker, MarkerContent, MarkerIcon} from "./components/ui/marker";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from "./components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./components/ui/message-scroller";
import {renderMarkdown} from "./markdown";
import type {Outgoing} from "./outbox";
import {
  type CallRow,
  type CallStatus,
  describeInput,
  type TranscriptRow,
} from "./transcript-entries";

function Badge({children, tone}: {children: string; tone?: string}) {
  return (
    <span className="message-badge" data-tone={tone}>
      {children}
    </span>
  );
}

function sourceLabel(source: TurnRecord["source"]) {
  switch (source.kind) {
    case "schedule":
      return `schedule ${source.id ?? ""}`.trim();
    case "parent":
      return "from parent agent";
    case "delivery":
      return `delivery ${source.id ?? ""}`.trim();
    default:
      return undefined;
  }
}

function UserMessage({
  text,
  badge,
  fromAgent,
}: {
  text: string;
  badge?: string;
  fromAgent?: boolean;
}) {
  return (
    <Message align="end">
      <MessageAvatar>{fromAgent ? <Bot /> : <UserRound />}</MessageAvatar>
      <MessageContent>
        <MessageHeader>{fromAgent ? "Parent agent" : "You"}</MessageHeader>
        <Bubble align="end" variant="tinted">
          <BubbleContent>{text}</BubbleContent>
        </Bubble>
        {badge && (
          <MessageFooter>
            <Badge tone={badgeTone(badge)}>{badge}</Badge>
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  );
}

function badgeTone(badge: string) {
  if (badge === "steer") return "steer";
  if (badge === "sending") return undefined;
  return "queued";
}

/** The badge of a message the history doesn't show yet. */
function outgoingBadge({state, mode}: Outgoing) {
  if (state === "sending") return "sending";
  if (state === "queued") return "queued";
  return mode === "steer" ? "steer" : undefined;
}

function AnswerMessage({
  text,
  status,
  cutOff,
}: {
  text: string;
  status?: TurnRecord["status"];
  cutOff?: boolean;
}) {
  const showStatus = status && status !== "completed" && status !== "running";
  return (
    <Message>
      <MessageAvatar>
        <Bot />
      </MessageAvatar>
      <MessageContent>
        <MessageHeader>Agent</MessageHeader>
        <Bubble variant="outline">
          {cutOff && !text.trim() ? (
            // A reply can spend the whole limit on reasoning, with no text.
            <BubbleContent className="markdown">
              <em>The reply was cut off before it had any text.</em>
            </BubbleContent>
          ) : (
            <BubbleContent
              className="markdown"
              // The renderer escapes every source character before adding formatting tags.
              // oxlint-disable-next-line react/no-danger
              dangerouslySetInnerHTML={{__html: renderMarkdown(text)}}
            />
          )}
        </Bubble>
        {(showStatus || cutOff) && (
          <MessageFooter>
            {cutOff && <Badge tone="failed">cut off</Badge>}
            {showStatus && <Badge tone={status}>{status}</Badge>}
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  );
}

function CallIcon({status}: {status: CallStatus}) {
  switch (status) {
    case "running":
      return <Play />;
    case "pending":
      return <Hourglass />;
    case "succeeded":
      return <Check />;
    case "failed":
      return <X />;
    case "cancelled":
      return <Ban />;
  }
}

const STATUS_LABELS: Record<CallStatus, string> = {
  running: "running",
  pending: "in the background",
  succeeded: "done",
  failed: "failed",
  cancelled: "cancelled",
};

function CallLine({row}: {row: CallRow}) {
  return (
    <div className="tool-line" data-status={row.status}>
      <span className="tool-icon">
        <CallIcon status={row.status} />
      </span>
      <span>
        <strong>{row.call.name}</strong>{" "}
        <code>{describeInput(row.call.input)}</code>
        {" · "}
        {STATUS_LABELS[row.status]}
        {row.output && <span className="status-detail"> — {row.output}</span>}
      </span>
    </div>
  );
}

/** The tool calls of one model step and each call's outcome. */
function StepCard({calls}: {calls: CallRow[]}) {
  const done = calls.every(
    ({status}) => status !== "running" && status !== "pending",
  );
  const [open, setOpen] = useState(!done);
  // Collapse once when the step finishes; the user may reopen it afterwards.
  const [seenDone, setSeenDone] = useState(done);
  if (done !== seenDone) {
    setSeenDone(done);
    if (done) setOpen(false);
  }
  const failed = calls.some(({status}) => status === "failed");
  return (
    <details
      className="turn-card"
      data-status={done ? (failed ? "failed" : "completed") : "running"}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="turn-status-icon">
          {done ? <Wrench /> : <Sparkles className="thinking-icon" />}
        </span>
        <span className="turn-summary-copy">
          <strong>{calls.map(({call}) => call.name).join(", ")}</strong>
          <span>
            {calls.length === 1 ? "1 tool call" : `${calls.length} tool calls`}
          </span>
        </span>
        <ChevronRight className="turn-chevron" />
      </summary>
      <div className="turn-body">
        <div className="turn-detail tool-detail">
          <div className="tool-lines">
            {calls.map((row) => (
              <CallLine key={row.call.id} row={row} />
            ))}
          </div>
        </div>
      </div>
    </details>
  );
}

function TurnEnd({
  status,
  reason,
}: {
  status: TurnRecord["status"];
  reason?: string;
}) {
  const label =
    status === "failed"
      ? "Turn failed"
      : status === "stopped"
        ? "Turn stopped"
        : "Turn interrupted";
  return (
    <Marker variant="separator" className="marker-important">
      <MarkerIcon>{status === "failed" ? <X /> : <Ban />}</MarkerIcon>
      <MarkerContent>
        {label}
        {reason ? (
          <>
            {" · "}
            <em>{reason}</em>
          </>
        ) : null}
      </MarkerContent>
    </Marker>
  );
}

function Row({row}: {row: TranscriptRow}) {
  switch (row.kind) {
    case "user": {
      const label = row.source ? sourceLabel(row.source) : undefined;
      return (
        <>
          {row.source?.kind === "schedule" && (
            <Marker>
              <MarkerIcon>
                <Clock3 />
              </MarkerIcon>
              <MarkerContent>
                Scheduled message {row.source.id ?? ""}
              </MarkerContent>
            </Marker>
          )}
          <UserMessage
            text={row.text}
            badge={label}
            fromAgent={row.source?.kind === "parent"}
          />
        </>
      );
    }
    case "steer":
      return (
        <>
          <Marker>
            <MarkerIcon>
              <GitBranch />
            </MarkerIcon>
            <MarkerContent>Steering the running turn</MarkerContent>
          </Marker>
          <UserMessage text={row.text} badge="steer" />
        </>
      );
    case "answer":
      return (
        <AnswerMessage
          text={row.text}
          status={row.status}
          cutOff={row.cutOff}
        />
      );
    case "step":
      // The text stays visible: models often answer in the same message as
      // a tool call, and a collapsed card would hide that answer.
      return (
        <>
          {row.text.trim() && (
            <AnswerMessage text={row.text} cutOff={row.cutOff} />
          )}
          <StepCard calls={row.calls} />
        </>
      );
    case "turn-end":
      return <TurnEnd status={row.status} reason={row.reason} />;
  }
}

function rowId(row: TranscriptRow) {
  return row.kind === "turn-end"
    ? `end-${row.turnId}`
    : `${row.kind}-${row.index}`;
}

export function Transcript({
  rows,
  pending,
  busy,
}: {
  rows: TranscriptRow[];
  /** Messages the user sent that the history doesn't show yet. */
  pending: Outgoing[];
  busy: boolean;
}) {
  return (
    <MessageScrollerProvider
      autoScroll
      defaultScrollPosition="last-anchor"
      scrollPreviousItemPeek={64}
    >
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent aria-busy={busy}>
            {rows.length === 0 && pending.length === 0 && (
              <div className="empty-conversation">
                <div className="empty-orbit">
                  <Sparkles />
                </div>
                <p className="eyebrow">Durable conversation</p>
                <h2>What should the agent work on?</h2>
                <p>
                  Start a turn, then steer it while tools run, interrupt it, or
                  watch each step as Restate Harness saves it.
                </p>
              </div>
            )}
            {rows.map((row) => (
              <MessageScrollerItem
                key={rowId(row)}
                messageId={rowId(row)}
                scrollAnchor={row.kind === "user" || row.kind === "steer"}
              >
                <Row row={row} />
              </MessageScrollerItem>
            ))}
            {pending.map((outgoing) => (
              <MessageScrollerItem
                key={`outgoing-${outgoing.id}`}
                messageId={`outgoing-${outgoing.id}`}
                scrollAnchor
              >
                <UserMessage
                  text={outgoing.text}
                  badge={outgoingBadge(outgoing)}
                />
              </MessageScrollerItem>
            ))}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}
