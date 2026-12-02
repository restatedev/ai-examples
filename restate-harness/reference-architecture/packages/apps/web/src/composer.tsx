import {
  Ban,
  GitBranch,
  type LucideIcon,
  MessageSquareText,
  RefreshCw,
  Send,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type {UiAgentClient} from "./agent-client";
import {errorMessage, type Notify, runAction, shortTurn} from "./format";
import type {Outbox} from "./outbox";

const MODES = ["ask", "steer", "interrupt"] as const;
type Mode = (typeof MODES)[number];

const MODE_COPY: Record<
  Mode,
  {label: string; description: string; placeholder: string; icon: LucideIcon}
> = {
  ask: {
    label: "Ask",
    description: "Starts a turn when idle; queues behind an active turn.",
    placeholder: "Ask the agent to do something…",
    icon: MessageSquareText,
  },
  steer: {
    label: "Steer",
    description:
      "Guides the current turn after its active tool batch completes.",
    placeholder: "Guide the active turn…",
    icon: GitBranch,
  },
  interrupt: {
    label: "Interrupt",
    description: "Stops unfinished work and asks the turn for a final summary.",
    placeholder: "Optional: explain why the active turn should stop…",
    icon: Ban,
  },
};

// While a turn runs, an ask waits in the queue; the placeholder says so.
const QUEUED_ASK_PLACEHOLDER = "Queue a request behind the active turn…";

// The protocol requires a reason; the UI supplies one when the user gives none.
const DEFAULT_INTERRUPT_REASON = "Interrupted by the user.";

type Send = (
  mode: Mode,
  message: string,
  replacement?: string,
  /** The message's ID in the outbox, for an ask or a steer. */
  shown?: string,
) => Promise<void>;

/**
 * Delivers one composer message in the chosen mode and reports the outcome.
 * Failures are reported and rethrown, so the composer restores the draft.
 */
function useSend(
  client: UiAgentClient,
  notify: Notify,
  onTurnStarted: (turnId: string) => void,
  outbox: Outbox,
): Send {
  async function ask(message: string, shown?: string) {
    const result = await client.ask(message);
    if (result.decision === "start") {
      if (shown) outbox.update(shown, {state: "accepted"});
      onTurnStarted(result.turnId);
      notify(`Turn started: ${shortTurn(result.turnId)}`);
      return;
    }
    if (shown) outbox.update(shown, {state: "queued"});
    notify(`Queued as message ${result.position} behind the running turn`);
  }

  async function steer(message: string, shown?: string) {
    const accepted = await client.steer(message);
    // Without a running turn, the agent handles the message as a new ask.
    if (shown)
      outbox.update(shown, {
        state: "accepted",
        ...(accepted ? {} : {mode: "ask"}),
      });
    notify(
      accepted
        ? "Steering delivered to the active turn"
        : "No turn was running, so the message was sent as a new request",
    );
  }

  async function interrupt(reason: string, replacement?: string) {
    // The controller queues the replacement with the interrupt, in one call,
    // so it starts the next turn even if this tab goes away.
    const accepted = await client.interrupt(
      reason,
      replacement?.trim() || undefined,
    );
    if (accepted) {
      notify("Interruption requested");
    } else {
      notify("Nothing to interrupt", true);
    }
  }

  return async (mode, message, replacement, shown) => {
    try {
      if (mode === "ask") {
        await ask(message, shown);
      } else if (mode === "steer") {
        await steer(message, shown);
      } else {
        await interrupt(message, replacement);
      }
    } catch (error) {
      notify(errorMessage(error), true);
      throw error;
    }
  };
}

/** The text to send, or undefined when this mode has nothing to send. */
function outgoingMessage(mode: Mode, draft: string) {
  const trimmed = draft.trim();
  if (trimmed) {
    return trimmed;
  }
  // Ask and steer need a message; only interrupt has a default.
  if (mode === "interrupt") {
    return DEFAULT_INTERRUPT_REASON;
  }
  return undefined;
}

/** Ask, steer or interrupt; each button's tooltip explains its mode. */
function ModeSwitcher({
  mode,
  setMode,
}: {
  mode: Mode;
  setMode: (mode: Mode) => void;
}) {
  return (
    <fieldset className="mode-switcher" aria-label="Message delivery mode">
      {MODES.map((candidate) => {
        const {icon: Icon, label, description} = MODE_COPY[candidate];
        return (
          <button
            aria-pressed={mode === candidate}
            data-active={mode === candidate}
            key={candidate}
            onClick={() => setMode(candidate)}
            title={description}
            type="button"
          >
            <Icon />
            {label}
          </button>
        );
      })}
    </fieldset>
  );
}

function SendIcon({mode, sending}: {mode: Mode; sending: boolean}) {
  if (sending) {
    return <RefreshCw className="spin" />;
  }
  return mode === "interrupt" ? <Ban /> : <Send />;
}

/**
 * Grows the textarea with its content, from one line up to the CSS
 * max-height, after which it scrolls.
 */
function useAutoHeight(value: string) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) {
      return;
    }
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [value]);
  return textarea;
}

/** Message input for a top-level agent: ask, steer or interrupt. */
export function Composer({
  client,
  notify,
  busy,
  status,
  outbox,
  onTurnStarted,
}: {
  client: UiAgentClient;
  notify: Notify;
  busy: boolean;
  /** The turn status, shown beside the mode switcher. */
  status: ReactNode;
  /** Shows an ask or a steer in the transcript while it is on its way. */
  outbox: Outbox;
  onTurnStarted: (turnId: string) => void;
}) {
  const [mode, setMode] = useState<Mode>("ask");
  const [message, setMessage] = useState("");
  const [replacement, setReplacement] = useState("");
  const [sending, setSending] = useState(false);
  const textarea = useAutoHeight(message);
  const send = useSend(client, notify, onTurnStarted, outbox);

  // Interrupt can go without a message, but only while there is a turn.
  const canSend = mode === "interrupt" ? busy : Boolean(message.trim());

  async function submit() {
    const outgoing = outgoingMessage(mode, message);
    if (!outgoing || sending) {
      return;
    }
    // An ask or a steer shows in the transcript at once, so the draft clears
    // now. An interrupt reason doesn't show there, so it clears on success.
    const shown = mode === "interrupt" ? undefined : outbox.add(mode, outgoing);
    if (shown) {
      setMessage("");
    }
    setSending(true);
    try {
      await send(mode, outgoing, replacement.trim() || undefined, shown);
      if (mode === "interrupt") {
        setMessage("");
        setReplacement("");
      }
    } catch {
      // useSend already reported the failure; bring the draft back for a
      // retry, unless the user started typing a new one.
      if (shown) {
        outbox.remove(shown);
        setMessage((current) => current || outgoing);
      }
    } finally {
      setSending(false);
      textarea.current?.focus();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  }

  const copy = MODE_COPY[mode];
  const placeholder =
    busy && mode === "ask" ? QUEUED_ASK_PLACEHOLDER : copy.placeholder;
  return (
    <div className="composer-shell">
      <div className="composer-toolbar">
        <ModeSwitcher mode={mode} setMode={setMode} />
        {status}
      </div>
      <div className="composer-box" data-mode={mode}>
        <textarea
          aria-label={`${copy.label} message`}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          ref={textarea}
          rows={1}
          value={message}
        />
        <button
          aria-label={copy.label}
          className="send-button"
          disabled={sending || !canSend}
          onClick={() => void submit()}
          type="button"
        >
          <SendIcon mode={mode} sending={sending} />
        </button>
      </div>
      {mode === "interrupt" && (
        <input
          className="replacement-input"
          onChange={(event) => setReplacement(event.target.value)}
          placeholder="Optional replacement request for the next turn"
          value={replacement}
        />
      )}
    </div>
  );
}

/**
 * A sub-agent only takes tasks from its parent, so its page offers just an
 * interrupt (and points at pending approvals).
 */
export function ChildControls({
  client,
  notify,
  busy,
  status,
  awaitingApproval,
}: {
  client: UiAgentClient;
  notify: Notify;
  busy: boolean;
  /** The turn status, shown beside the interrupt button. */
  status: ReactNode;
  awaitingApproval: boolean;
}) {
  function interrupt() {
    return runAction(notify, async () => {
      const accepted = await client.interrupt(DEFAULT_INTERRUPT_REASON);
      if (!accepted) {
        return ["Nothing to interrupt", true];
      }
      return "Interruption requested";
    });
  }

  return (
    <div className="composer-shell">
      <div className="composer-toolbar">
        {status}
        <button
          type="button"
          className="button secondary small"
          disabled={!busy}
          onClick={() => void interrupt()}
        >
          <Ban /> Interrupt
        </button>
      </div>
      <p className="empty-copy">
        Sub-agent conversation — only its parent can send tasks and follow-ups.
        {awaitingApproval &&
          " It is waiting for approval: respond in the Approvals panel, or interrupt its task."}
      </p>
    </div>
  );
}
