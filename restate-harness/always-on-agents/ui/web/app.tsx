import {
  Activity,
  AtSign,
  Car,
  ChefHat,
  Code,
  Compass,
  Crown,
  Gem,
  GraduationCap,
  HeartPulse,
  House,
  Laptop,
  Leaf,
  Lightbulb,
  Mail,
  Music,
  Newspaper,
  Plane,
  Rocket,
  ShoppingBag,
  Star,
  Telescope,
  Wallet,
  Bell,
  CalendarClock,
  Plug,
  Settings as SettingsIcon,
  StickyNote,
  Trash2,
  Bot,
  Check,
  ChevronRight,
  Clock3,
  Hash,
  Hourglass,
  ListTodo,
  MessagesSquare,
  Send,
  ShieldCheck,
  ShieldQuestion,
  ShieldX,
  Sparkles,
  Square,
  UserRound,
  Users,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {Bubble, BubbleContent} from "./components/ui/bubble";
import {Marker, MarkerContent, MarkerIcon} from "./components/ui/marker";
import {
  Message as MessageRow,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from "./components/ui/message";
import {useMessageScroller, useMessageScrollerScrollable} from "@shadcn/react/message-scroller";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./components/ui/message-scroller";
import {renderMarkdown} from "./markdown";
import {BoardView, TaskView} from "./board";
import {
  type Approval,
  cancelSchedule,
  decide,
  dismissError,
  forgetNote,
  type LobbyMessage,
  postLobby,
  setConnector,
  setRule,
  type Settings,
  type FeedEntry,
  loadOlder,
  type Message,
  type PersonaInfo,
  select,
  send,
  snapshot,
  stop,
  subscribe,
  userText,
  type View,
} from "./store";

const useStore = () => useSyncExternalStore(subscribe, snapshot);

export function App() {
  const state = useStore();
  const [toast, setToast] = useState<{text: string; error: boolean}>();
  const notify = (text: string, error = false) => {
    setToast({text, error});
    setTimeout(() => setToast(undefined), 3500);
  };
  const persona = state.personas.find((p) => p.id === state.tab);
  const waiting = state.approvals.length;
  return (
    <div className="app-shell personas-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <Users />
          </span>
          <div className="brand-copy">
            <h1>Personas</h1>
            <span>
              {state.personas.length} on the team
              {waiting ? ` · ${waiting} waiting for you` : ""}
            </span>
          </div>
        </div>
        <div className="topbar-actions">
          {waiting > 0 && (
            <button type="button" className="waiting-button" onClick={() => select("approvals")} title="Waiting for you">
              <ShieldQuestion />
              <span>{waiting}</span>
            </button>
          )}
          <span className="connection-status" data-connected={state.connected}>
            <span className="connection-dot" />
            {state.connected ? "live" : "connecting"}
          </span>
        </div>
      </header>

      <nav className="persona-tabs" aria-label="Views">
        <Tab active={state.tab === "you"} onClick={() => select("you")}>
          <SettingsIcon />
          You
        </Tab>
        <Tab active={state.tab === "approvals"} onClick={() => select("approvals")}>
          <ShieldQuestion />
          Approvals
          {waiting > 0 && <span className="tab-count">{waiting}</span>}
        </Tab>
        <Tab active={state.tab === "lobby"} onClick={() => select("lobby")}>
          <Hash />
          Lobby
        </Tab>
        <Tab active={state.tab === "board" || state.tab.startsWith("task:")} onClick={() => select("board")}>
          <ListTodo />
          Board
        </Tab>
        <Tab active={state.tab === "feed"} onClick={() => select("feed")}>
          <Activity />
          Activity
        </Tab>
      </nav>

      {(state.tab === "lobby" || persona) && <Members personas={state.personas} open={state.tab} />}

      <main className="persona-pane">
        {state.tab === "lobby" ? (
          <>
            <LobbyView messages={state.lobby} personas={state.personas} />
            <LobbyComposer personas={state.personas} notify={notify} />
          </>
        ) : state.tab === "board" ? (
          <BoardView board={state.board} personas={state.personas} notify={notify} />
        ) : state.tab.startsWith("task:") ? (
          <TaskView view={state.tasks[state.tab.slice(5)]} personas={state.personas} notify={notify} />
        ) : state.tab === "approvals" ? (
          state.approvals.length ? (
            <div className="page-scroll">
              <Approvals approvals={state.approvals} personas={state.personas} notify={notify} />
            </div>
          ) : (
            <Empty icon={ShieldCheck} title="Nothing waits for you" text="When a persona wants to do something others can see, it asks here first." />
          )
        ) : state.tab === "feed" ? (
          <Feed entries={state.feed.entries} personas={state.personas} loaded={state.feed.loaded} />
        ) : state.tab === "you" ? (
          <You settings={state.settings} notify={notify} />
        ) : persona ? (
          <>
            <Approvals
              approvals={state.approvals.filter((a) => a.personaId === persona.id)}
              personas={state.personas}
              notify={notify}
            />
            <Conversation
              key={persona.id}
              persona={persona}
              view={state.views[persona.id] ?? {start: 0, pending: []}}
              notify={notify}
            />
            <Composer persona={persona} notify={notify} />
          </>
        ) : (
          <Empty icon={Sparkles} title="Connecting to your team…" />
        )}
      </main>

      {(toast || state.error) && (
        <div className="toasts">
          {state.error && (
            <button type="button" className="toast" data-error onClick={dismissError} title="Dismiss">
              <X />
              <span>{state.error}</span>
            </button>
          )}
          {toast && (
            <div className="toast" data-error={toast.error}>
              {toast.error ? <X /> : <Check />}
              <span>{toast.text}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Tab({active, onClick, children}: {active: boolean; onClick: () => void; children: ReactNode}) {
  return (
    <button type="button" className="persona-tab" data-active={active} onClick={onClick}>
      {children}
    </button>
  );
}

export function Empty({icon: Icon, title, text}: {icon: LucideIcon; title: string; text?: string}) {
  return (
    <div className="empty-conversation">
      <div className="empty-orbit">
        <Icon />
      </div>
      <p className="eyebrow">Durable persona</p>
      <h2>{title}</h2>
      {text && <p>{text}</p>}
    </div>
  );
}

// ---- Approvals ----

function Approvals({
  approvals,
  personas,
  notify,
}: {
  approvals: Approval[];
  personas: PersonaInfo[];
  notify: (text: string, error?: boolean) => void;
}) {
  const [busy, setBusy] = useState<string>();
  if (!approvals.length) return null;
  const answer = async (code: string, choice: "once" | "always" | "deny") => {
    setBusy(code);
    try {
      notify(await decide(code, choice));
    } catch (error) {
      notify(String((error as Error).message), true);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section className="card-list approvals" aria-label="Waiting for you">
      {approvals.map((a) => (
        <article className="approval-card" key={a.code}>
          <div className="card-kicker">
            <ShieldQuestion /> Waiting for you · {personas.find((p) => p.id === a.personaId)?.name ?? a.personaId}
          </div>
          <h3>
            May I use <code>{a.tool}</code>?
          </h3>
          <p className="card-meta">{JSON.stringify(a.input)}</p>
          <div className="card-actions">
            <button type="button" className="button small approve" disabled={busy === a.code} onClick={() => answer(a.code, "once")}>
              <ShieldCheck /> Allow
            </button>
            <button type="button" className="button small secondary" disabled={busy === a.code} onClick={() => answer(a.code, "always")}>
              Always
            </button>
            <button type="button" className="button small reject" disabled={busy === a.code} onClick={() => answer(a.code, "deny")}>
              <ShieldX /> Deny
            </button>
          </div>
        </article>
      ))}
    </section>
  );
}

// ---- A persona's conversation ----

type Row =
  | {kind: "you"; id: string; text: string; badge?: string}
  | {kind: "work"; id: string; work: string; text: string}
  | {kind: "tools"; id: string; calls: {id: string; name: string; input: unknown; result?: unknown}[]}
  | {kind: "reply"; id: string; text: string};

const WORK: Record<string, {label: string; icon: LucideIcon}> = {
  routine: {label: "Routine", icon: Clock3},
  event: {label: "Event", icon: Zap},
  request: {label: "Request", icon: Users},
  replies: {label: "Replies", icon: MessagesSquare},
  lobby: {label: "Lobby", icon: Hash},
  task: {label: "Task", icon: ListTodo},
};

/** What woke the persona, from its heading: "[kind]", "[kind to everyone, from someone]"... */
function work(content: string): {kind: "work"; work: string; text: string} {
  const match = /^\[(\w+)[^\]]*?(?: from ([^\]]+))?\]\s*/.exec(content);
  const first = (match ? content.slice(match[0].length) : content).split("\n")[0] ?? "";
  return {kind: "work", work: match?.[1] ?? "work", text: match?.[2] ? `${match[2]}: ${first}` : first};
}

/** Messages as rows: what you said, other work that arrived, tool calls with their results, replies. */
function rows(view: View): Row[] {
  const messages = view.messages ?? [];
  const results = new Map<string, unknown>();
  for (const m of messages) if (m.role === "tool") results.set(m.callId, m.result);
  const out: Row[] = [];
  messages.forEach((m: Message, i) => {
    const id = String(view.start + i);
    if (m.role === "user") {
      const mine = userText(m);
      // What you said to the persona, or into its running turn. A lobby message it
      // heard while working arrives the same way, but is work, not yours.
      if (mine !== undefined && !mine.startsWith("[")) {
        out.push({kind: "you", id, text: mine, badge: m.content.startsWith("[chat]") ? undefined : "steer"});
        return;
      }
      out.push({id, ...work(mine ?? m.content)});
    } else if (m.role === "assistant") {
      if (m.calls?.length)
        out.push({kind: "tools", id: `${id}-tools`, calls: m.calls.map((c) => ({...c, result: results.get(c.id)}))});
      if (m.content) out.push({kind: "reply", id, text: m.content});
    }
  });
  for (const p of view.pending) out.push({kind: "you", id: `pending-${p.id}`, text: p.text, badge: "sending"});
  return out;
}

function Conversation({
  persona,
  view,
  notify,
}: {
  persona: PersonaInfo;
  view: View;
  notify: (text: string, error?: boolean) => void;
}) {
  const list = useMemo(() => rows(view), [view]);
  const [older, setOlder] = useState(false);
  const earlier = async () => {
    setOlder(true);
    try {
      await loadOlder(persona.id);
    } catch (error) {
      notify(String((error as Error).message), true);
    } finally {
      setOlder(false);
    }
  };
  return (
    <div className="transcript-frame">
      <MessageScrollerProvider defaultScrollPosition="end" scrollPreviousItemPeek={64}>
        <MessageScroller>
          <MessageScrollerViewport preserveScrollOnPrepend>
            <MessageScrollerContent aria-busy={persona.busy}>
              {!view.messages && <Empty icon={Sparkles} title={`Opening ${persona.name}…`} />}
              {view.messages && list.length === 0 && (
                <Empty
                  icon={Bot}
                  title={`Say hi to ${persona.name}`}
                  text="It keeps working while you're away: every step is durable in Restate."
                />
              )}
              {view.messages && view.start > 0 && (
                <button type="button" className="button ghost small earlier" disabled={older} onClick={earlier}>
                  Earlier messages
                </button>
              )}
              {list.map((row) => (
                <MessageScrollerItem key={row.id} messageId={row.id} scrollAnchor={false}>
                  <RowView row={row} persona={persona} />
                </MessageScrollerItem>
              ))}
              {persona.busy && (
                <MessageScrollerItem messageId="working">
                  <div className="status-strip running working">
                    <Sparkles className="thinking-icon" />
                    <strong className="shimmer">{persona.name} is working…</strong>
                  </div>
                </MessageScrollerItem>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
          <FollowEnd count={list.length + (persona.busy ? 1 : 0)} mine={list.at(-1)?.kind === "you"} />
        </MessageScroller>
      </MessageScrollerProvider>
    </div>
  );
}

/**
 * Keeps the newest message in view: when something arrives and you were at the
 * bottom, or it's your own message, scroll to it. Scrolled up to read? Stay put;
 * the Latest button brings you down.
 */
function FollowEnd({count, mine}: {count: number; mine: boolean}) {
  const {scrollToEnd} = useMessageScroller();
  // `end`: there's more below. Read before the new content lays out.
  const {end: moreBelow} = useMessageScrollerScrollable();
  const wasAtEnd = useRef(true);
  const seen = useRef(count);
  useEffect(() => {
    if (count !== seen.current && (wasAtEnd.current || mine))
      requestAnimationFrame(() => scrollToEnd({behavior: "smooth"}));
    seen.current = count;
  }, [count, mine, scrollToEnd]);
  useEffect(() => {
    wasAtEnd.current = !moreBelow;
  }, [moreBelow]);
  return null;
}

function RowView({row, persona}: {row: Row; persona: PersonaInfo}) {
  switch (row.kind) {
    case "you":
      return (
        <MessageRow align="end">
          <MessageAvatar>
            <UserRound />
          </MessageAvatar>
          <MessageContent>
            <MessageHeader>You</MessageHeader>
            <Bubble align="end" variant="tinted">
              <BubbleContent>{row.text}</BubbleContent>
            </Bubble>
            {row.badge && (
              <MessageFooter>
                <span className="message-badge" data-tone={row.badge === "steer" ? "steer" : "queued"}>
                  {row.badge}
                </span>
              </MessageFooter>
            )}
          </MessageContent>
        </MessageRow>
      );
    case "work": {
      const {label, icon: Icon} = WORK[row.work] ?? {label: "Work", icon: Zap};
      return (
        <Marker variant="separator">
          <MarkerIcon>
            <Icon />
          </MarkerIcon>
          <MarkerContent>
            {label} · {row.text.slice(0, 140)}
          </MarkerContent>
        </Marker>
      );
    }
    case "tools":
      return <ToolCard calls={row.calls} />;
    case "reply":
      return (
        <MessageRow data-persona style={tint(persona.id, persona.name)}>
          <MessageAvatar>
            <PersonaBadge id={persona.id} name={persona.name} />
          </MessageAvatar>
          <MessageContent>
            <MessageHeader>{persona.name}</MessageHeader>
            <Bubble variant="outline">
              <BubbleContent
                className="markdown"
                // The renderer escapes every source character before adding formatting tags.
                dangerouslySetInnerHTML={{__html: renderMarkdown(row.text)}}
              />
            </Bubble>
          </MessageContent>
        </MessageRow>
      );
  }
}

const failed = (result: unknown) =>
  typeof result === "object" && result !== null && (result as {status?: string}).status === "error";

/** A call's main argument in one line: its only string field, or its input as JSON. */
function argument(input: unknown): string | undefined {
  if (input === null || typeof input !== "object") return input === undefined ? undefined : String(input);
  const strings = Object.values(input).filter((v): v is string => typeof v === "string");
  if (strings.length === 1) return strings[0];
  const json = JSON.stringify(input);
  return json === "{}" ? undefined : json;
}

/** A tool's result: its text as Markdown when it has one, JSON otherwise. */
function ToolOutput({result}: {result: unknown}) {
  if (result === undefined) return null;
  const r = result as {status?: string; message?: string; output?: unknown};
  const output = r?.output as {answer?: unknown} | string | undefined;
  const text =
    r?.status === "error"
      ? r.message
      : typeof output === "string"
        ? output
        : typeof output?.answer === "string"
          ? output.answer
          : undefined;
  if (text)
    return (
      <div
        className="markdown tool-output"
        // The renderer escapes every source character before adding formatting tags.
        dangerouslySetInnerHTML={{__html: renderMarkdown(text)}}
      />
    );
  return <pre className="tool-result">{JSON.stringify(output ?? result, null, 2)}</pre>;
}

/** "searchWeb ×4, remember": each tool once, with how many calls. */
function toolNames(calls: {name: string}[]) {
  const counts = new Map<string, number>();
  for (const c of calls) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(", ");
}

function ToolCard({calls}: {calls: {id: string; name: string; input: unknown; result?: unknown}[]}) {
  const done = calls.every((c) => c.result !== undefined);
  const anyFailed = calls.some((c) => failed(c.result));
  return (
    <details className="turn-card" data-status={!done ? "running" : anyFailed ? "failed" : "completed"}>
      <summary>
        <span className="turn-status-icon">{!done ? <Sparkles className="thinking-icon" /> : anyFailed ? <X /> : <Wrench />}</span>
        <span className="turn-summary-copy">
          <strong>{toolNames(calls)}</strong>
          <span>
            {calls.length === 1 ? "1 tool call" : `${calls.length} tool calls`}
            {anyFailed ? " · failed" : !done ? " · running" : ""}
          </span>
        </span>
        <ChevronRight className="turn-chevron" />
      </summary>
      <div className="turn-body">
        <div className="tool-lines">
          {calls.map((c) => (
            <div
              className="tool-line"
              key={c.id}
              data-status={c.result === undefined ? "pending" : failed(c.result) ? "failed" : "succeeded"}
            >
              <span className="tool-icon">
                {c.result === undefined ? <Hourglass /> : failed(c.result) ? <X /> : <Check />}
              </span>
              <div className="tool-call">
                <code>{c.name}</code>
                {argument(c.input) && <span className="tool-arg">{argument(c.input)}</span>}
                <ToolOutput result={c.result} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}

// ---- Composer ----

function Composer({persona, notify}: {persona: PersonaInfo; notify: (text: string, error?: boolean) => void}) {
  const [draft, setDraft] = useState("");
  const [stopping, setStopping] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = area.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${Math.min(t.scrollHeight, 160)}px`;
  }, [draft]);

  const submit = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    try {
      await send(persona.id, text);
    } catch (error) {
      setDraft(text);
      notify(String((error as Error).message), true);
    }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !matchMedia("(pointer: coarse)").matches) {
      event.preventDefault();
      void submit();
    }
  };
  const interrupt = async () => {
    setStopping(true);
    try {
      notify((await stop(persona.id)) ? `Stopping ${persona.name}` : "Nothing to stop");
    } catch (error) {
      notify(String((error as Error).message), true);
    } finally {
      setStopping(false);
    }
  };
  return (
    <div className="composer-shell">
      <form
        className="composer-box"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <textarea
          ref={area}
          rows={1}
          value={draft}
          enterKeyHint="send"
          placeholder={persona.busy ? `Steer ${persona.name}…` : `Message ${persona.name}…`}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKey}
        />
        {persona.busy && (
          <button type="button" className="icon-button danger stop-button" title="Stop" disabled={stopping} onClick={interrupt}>
            <Square />
          </button>
        )}
        <button type="submit" className="send-button" title="Send" disabled={!draft.trim()}>
          <Send />
        </button>
      </form>
    </div>
  );
}

// ---- Activity ----

const KIND_ICON: Record<string, LucideIcon> = {
  started: Sparkles,
  done: Check,
  update: MessagesSquare,
  failed: X,
  decision: ShieldQuestion,
  approved: ShieldCheck,
  denied: ShieldX,
  expired: Clock3,
  event: Zap,
  routine: Clock3,
  quiet: Check,
};

function Feed({entries, personas, loaded}: {entries: FeedEntry[]; personas: PersonaInfo[]; loaded: boolean}) {
  const sorted = useMemo(() => [...entries].sort((a, b) => b.at - a.at), [entries]);
  if (!loaded) return <Empty icon={Bell} title="Loading activity…" />;
  if (!sorted.length) return <Empty icon={Bell} title="Nothing yet" />;
  const name = (id?: string) => personas.find((p) => p.id === id)?.name ?? id ?? "Team";
  return (
    <ol className="feed-list">
      {sorted.map((entry) => {
        const Icon = KIND_ICON[entry.kind] ?? Bell;
        return (
          <li className="feed-item" key={entry.id} data-kind={entry.kind}>
            <span className="feed-icon">
              <Icon />
            </span>
            <div>
              <div className="feed-meta">
                <strong>{name(entry.personaId)}</strong>
                <span>{entry.kind}</span>
                <time>{new Date(entry.at).toLocaleString([], {dateStyle: "short", timeStyle: "short"})}</time>
              </div>
              <div
                className="markdown feed-text"
                dangerouslySetInnerHTML={{__html: renderMarkdown(entry.text.replace(/^\[\w+\]\s*/, ""))}}
              />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ---- The lobby ----

/**
 * Markdown, with @mentions of the team picked out. Only in text: a mention
 * inside a link's address stays as it is. Mentions are IDs, so they carry no markup.
 */
function withMentions(text: string, ids: Set<string>) {
  return renderMarkdown(text)
    .split(/(<[^>]*>)/)
    .map((part) =>
      part.startsWith("<")
        ? part
        : part.replace(/@([a-z][a-z0-9-]*)/gi, (whole, id: string) => {
            const key = id.toLowerCase();
            return ids.has(key) || key === "all" || key === "everyone" ? `<span class="mention">${whole}</span>` : whole;
          }),
    )
    .join("");
}

function LobbyView({
  messages: room,
  personas,
}: {
  messages: {start: number; messages?: LobbyMessage[]; pending: {id: string; text: string}[]};
  personas: PersonaInfo[];
}) {
  const ids = useMemo(() => new Set(personas.map((p) => p.id)), [personas]);
  const name = (id: string) => personas.find((p) => p.id === id)?.name ?? id;
  const working = personas.filter((p) => p.busy);
  return (
    <div className="transcript-frame">
      <MessageScrollerProvider defaultScrollPosition="end" scrollPreviousItemPeek={64}>
        <MessageScroller>
          <MessageScrollerViewport>
            <MessageScrollerContent>
              {!room.messages && <Empty icon={Hash} title="Joining the lobby…" />}
              {room.messages?.length === 0 && room.pending.length === 0 && (
                <Empty
                  icon={Hash}
                  title="The lobby"
                  text="Everyone's here. @mention a persona to bring it in; a message to no one goes to everyone, and whoever it concerns answers."
                />
              )}
              {room.messages?.map((m) => (
                <MessageScrollerItem key={m.n} messageId={`lobby-${m.n}`} scrollAnchor={false}>
                  {m.kind === "report" ? (
                    <button type="button" className="report-line" data-failed={!!m.failed} style={tint(m.from, name(m.from))} onClick={() => select(m.from)}>
                      <PersonaBadge id={m.from} name={name(m.from)} />
                      <span>
                        <strong>{name(m.from)}</strong> {m.text}
                      </span>
                      <span className="report-open">Open chat ›</span>
                    </button>
                  ) : m.kind === "join" ? (
                    <MessageRow className="join" data-persona style={tint(m.from, name(m.from))}>
                      <MessageAvatar>
                        <PersonaBadge id={m.from} name={name(m.from)} />
                      </MessageAvatar>
                      <MessageContent>
                        <MessageHeader>{name(m.from)} joined</MessageHeader>
                        <Bubble variant="outline">
                          <BubbleContent
                            className="markdown"
                            dangerouslySetInnerHTML={{__html: withMentions(m.text, ids).replace("👋", '<span class="wave">👋</span>')}}
                          />
                        </Bubble>
                      </MessageContent>
                    </MessageRow>
                  ) : m.from === "user" ? (
                    <MessageRow align="end">
                      <MessageAvatar>
                        <UserRound />
                      </MessageAvatar>
                      <MessageContent>
                        <MessageHeader>You</MessageHeader>
                        <Bubble align="end" variant="tinted">
                          <BubbleContent className="markdown" dangerouslySetInnerHTML={{__html: withMentions(m.text, ids)}} />
                        </Bubble>
                        {m.woke.length > 0 && <Woke ids={m.woke} name={name} />}
                      </MessageContent>
                    </MessageRow>
                  ) : (
                    <MessageRow data-persona style={tint(m.from, name(m.from))}>
                      <MessageAvatar>
                        <PersonaBadge id={m.from} name={name(m.from)} />
                      </MessageAvatar>
                      <MessageContent>
                        <MessageHeader>{name(m.from)}</MessageHeader>
                        <Bubble variant="outline">
                          <BubbleContent className="markdown" dangerouslySetInnerHTML={{__html: withMentions(m.text, ids)}} />
                        </Bubble>
                        {m.woke.length > 0 && <Woke ids={m.woke} name={name} />}
                      </MessageContent>
                    </MessageRow>
                  )}
                </MessageScrollerItem>
              ))}
              {room.pending.map((p) => (
                <MessageScrollerItem key={p.id} messageId={`pending-${p.id}`}>
                  <MessageRow align="end">
                    <MessageAvatar>
                      <UserRound />
                    </MessageAvatar>
                    <MessageContent>
                      <Bubble align="end" variant="tinted">
                        <BubbleContent>{p.text}</BubbleContent>
                      </Bubble>
                      <MessageFooter>
                        <span className="message-badge" data-tone="queued">sending</span>
                      </MessageFooter>
                    </MessageContent>
                  </MessageRow>
                </MessageScrollerItem>
              ))}
              {working.length > 0 && (
                <MessageScrollerItem messageId="lobby-working">
                  <div className="status-strip running working">
                    <Sparkles className="thinking-icon" />
                    <strong className="shimmer">
                      {working.map((p) => p.name).join(", ")} {working.length === 1 ? "is" : "are"} working…
                    </strong>
                  </div>
                </MessageScrollerItem>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
          <FollowEnd
            count={(room.messages?.length ?? 0) + room.pending.length + working.length}
            mine={room.pending.length > 0 || room.messages?.at(-1)?.from === "user"}
          />
        </MessageScroller>
      </MessageScrollerProvider>
    </div>
  );
}

function Woke({ids, name}: {ids: string[]; name: (id: string) => string}) {
  return (
    <MessageFooter>
      <span className="woke">
        <AtSign /> {ids.map(name).join(", ")}
      </span>
    </MessageFooter>
  );
}

/** The team, pinned above the lobby and every chat: tap one to open its conversation. */
function Members({personas, open}: {personas: PersonaInfo[]; open: string}) {
  if (!personas.length) return null;
  return (
    <nav className="members" aria-label="Team">
      {personas.map((p) => (
        <button
          type="button"
          key={p.id}
          className="member"
          data-active={p.id === open}
          onClick={() => select(p.id)}
          title={`Chat with ${p.name}`}
          style={tint(p.id, p.name)}
        >
          <PersonaBadge id={p.id} name={p.name} busy={p.busy} />
          <span>{p.name}</span>
        </button>
      ))}
    </nav>
  );
}

function LobbyComposer({personas, notify}: {personas: PersonaInfo[]; notify: (text: string, error?: boolean) => void}) {
  const [draft, setDraft] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = area.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${Math.min(t.scrollHeight, 160)}px`;
  }, [draft]);
  // The @word being typed, if any: suggest the personas it could be.
  const typing = /(?:^|\s)@([a-z0-9-]*)$/i.exec(draft)?.[1]?.toLowerCase();
  const suggestions =
    typing === undefined
      ? []
      : personas.filter((p) => p.id.startsWith(typing) || p.name.toLowerCase().startsWith(typing));
  const mention = (id: string) => {
    setDraft((d) => d.replace(/@([a-z0-9-]*)$/i, `@${id} `));
    area.current?.focus();
  };
  const submit = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    try {
      await postLobby(text);
    } catch (error) {
      setDraft(text);
      notify(String((error as Error).message), true);
    }
  };
  return (
    <div className="composer-shell">
      {suggestions.length > 0 && (
        <div className="mention-suggestions">
          {suggestions.map((p) => (
            <button type="button" key={p.id} className="persona-tab" onClick={() => mention(p.id)}>
              <PersonaBadge id={p.id} name={p.name} />@{p.id}
            </button>
          ))}
        </div>
      )}
      <form
        className="composer-box"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <textarea
          ref={area}
          rows={1}
          value={draft}
          enterKeyHint="send"
          placeholder="Message the lobby… @ to bring someone in"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !matchMedia("(pointer: coarse)").matches) {
              event.preventDefault();
              if (suggestions.length === 1 && typing !== undefined) mention(suggestions[0]!.id);
              else void submit();
            }
          }}
        />
        <button type="submit" className="send-button" title="Send" disabled={!draft.trim()}>
          <Send />
        </button>
      </form>
    </div>
  );
}

// ---- The user's page ----

function Section({icon: Icon, title, hint, children}: {icon: LucideIcon; title: string; hint?: string; children: ReactNode}) {
  return (
    <section className="settings-card">
      <header>
        <Icon />
        <div>
          <h2>{title}</h2>
          {hint && <p>{hint}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}

function You({settings, notify}: {settings?: Settings; notify: (text: string, error?: boolean) => void}) {
  const [busy, setBusy] = useState<string>();
  if (!settings) return <Empty icon={SettingsIcon} title="Loading your setup…" />;
  const name = (id: string) => settings.personas.find((p) => p.id === id)?.name ?? id;
  const act = async (key: string, run: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await run();
      notify(done);
    } catch (error) {
      notify(String((error as Error).message), true);
    } finally {
      setBusy(undefined);
    }
  };
  const rules = Object.entries(settings.rules).filter(([, r]) => r === "allow");
  const notes = Object.entries(settings.notes);
  return (
    <div className="page-scroll settings-page">
      <div className="settings-intro">
        <p className="eyebrow">{settings.facts.name || "You"}</p>
        <h2>Your setup</h2>
        <p>
          Change anything here, or ask <strong>Support</strong> in the lobby. Recurring work is <strong>Scheduler</strong>'s.
        </p>
      </div>

      <Section icon={Plug} title="Apps" hint="Sample apps: no account needed.">
        <div className="connector-list">
          {settings.connectors.map((c) => (
            <div className="connector" key={c.kind} data-connected={c.connected}>
              <div>
                <strong>{c.name}</strong>
                <p>{c.does}</p>
                <small>{c.usedBy.length ? `Used by ${c.usedBy.map(name).join(", ")}` : "No persona uses it yet"}</small>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={c.connected}
                className="web-search-toggle"
                disabled={busy === c.kind}
                onClick={() =>
                  act(c.kind, () => setConnector(c.kind, !c.connected), `${c.name} ${c.connected ? "disconnected" : "connected"}`)
                }
              >
                <span className="web-search-toggle-track">
                  <span />
                </span>
              </button>
            </div>
          ))}
        </div>
      </Section>

      <Section icon={Users} title="Team" hint="Chief builds it; Support changes who may use what.">
        <div className="state-list">
          {settings.personas.map((p) => (
            <div className="state-row" key={p.id}>
              <div>
                <code>
                  {p.name} · @{p.id}
                  {p.primary ? " · primary" : p.id === "support" || p.id === "scheduler" ? " · built-in" : ""}
                </code>
                <p>{p.role}</p>
                <small>{p.grants.join(" · ") || "no apps"}</small>
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section icon={CalendarClock} title="Schedules" hint="Scheduler keeps these. Ask it in the lobby to add one.">
        {settings.routines.length === 0 ? (
          <p className="empty-copy">Nothing recurring.</p>
        ) : (
          <div className="state-list">
            {settings.routines.map((r) => (
              <div className="state-row" key={r.id}>
                <div>
                  <code>
                    {name(r.personaId)} · {r.id}
                  </code>
                  <p>{r.instruction}</p>
                  <small>
                    Next: {new Date(r.next).toLocaleString([], {dateStyle: "medium", timeStyle: "short", timeZone: "UTC"})} UTC
                  </small>
                </div>
                <button
                  type="button"
                  className="icon-button danger"
                  title="Cancel"
                  disabled={busy === r.id}
                  onClick={() => act(r.id, () => cancelSchedule(r.id), "Cancelled")}
                >
                  <Trash2 />
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section icon={ShieldCheck} title="Always allowed" hint="These run without asking you. Everything else that others can see asks first.">
        {rules.length === 0 ? (
          <p className="empty-copy">Nothing: every such action asks you.</p>
        ) : (
          <div className="state-list">
            {rules.map(([tool]) => (
              <div className="state-row" key={tool}>
                <div>
                  <code>{tool}</code>
                </div>
                <button type="button" className="button small secondary" disabled={busy === tool} onClick={() => act(tool, () => setRule(tool, "ask"), `${tool} asks first again`)}>
                  Ask again
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section icon={Zap} title="Triggers" hint="Which app events wake whom. Ask Support in the lobby to add one.">
        {settings.triggers.length === 0 && <p className="empty-copy">None.</p>}
        <div className="state-list">
          {settings.triggers.map((t) => (
            <div className="state-row" key={`t-${t.id}`}>
              <div>
                <code>
                  {t.source}
                  {t.channel ? ` · #${t.channel}` : ""} → {name(t.personaId)}
                </code>
                <p>{t.phrase ? `When it says “${t.phrase}”. ` : ""}{t.instruction}</p>
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section icon={StickyNote} title="What the team knows about you" hint="Saved as you talk. Every persona sees these in every prompt.">
        {notes.length === 0 ? (
          <p className="empty-copy">No notes yet.</p>
        ) : (
          <div className="state-list">
            {notes.map(([key, note]) => (
              <div className="state-row" key={key}>
                <div>
                  <code>{key}</code>
                  <p>{note}</p>
                </div>
                <button type="button" className="icon-button danger" title="Forget" disabled={busy === key} onClick={() => act(key, () => forgetNote(key), `Forgot ${key}`)}>
                  <Trash2 />
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

// ---- Each persona's look: a color and an icon, the same everywhere ----

const PALETTE = ["#7c6cf0", "#2f9e8f", "#d9822b", "#3b82d6", "#c2558e", "#5a9e3a", "#b8902a", "#8a63d2", "#d1584f", "#2a8fb8"];
const FIXED: Record<string, {color: string; Icon: LucideIcon}> = {
  chief: {color: "#7c6cf0", Icon: Crown},
  support: {color: "#2f9e8f", Icon: Wrench},
  scheduler: {color: "#d9822b", Icon: CalendarClock},
};
/** Icons by what a persona's name or ID says it does; the first match wins. */
const BY_WORD: [RegExp, LucideIcon][] = [
  [/trav|trip|flight|fly|hotel/, Plane],
  [/\bev\b|ev-|car|drive|road/, Car],
  [/laptop|computer|tech|gadget/, Laptop],
  [/mail|inbox/, Mail],
  [/scout|research|search|watch/, Telescope],
  [/sell|shop|buy|deal|market/, ShoppingBag],
  [/budget|money|financ|invest|tax/, Wallet],
  [/health|fit|sport|run/, HeartPulse],
  [/code|dev|git|engineer/, Code],
  [/food|recipe|cook|meal/, ChefHat],
  [/news|read/, Newspaper],
  [/music|song/, Music],
  [/home|house|garden/, House],
  [/learn|study|course|tutor/, GraduationCap],
];
const FALLBACK: LucideIcon[] = [Sparkles, Bot, Star, Rocket, Lightbulb, Leaf, Compass, Gem];

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

function look(id: string, name: string): {color: string; Icon: LucideIcon} {
  const fixed = FIXED[id];
  if (fixed) return fixed;
  const words = `${id} ${name}`.toLowerCase();
  const Icon = BY_WORD.find(([re]) => re.test(words))?.[1] ?? FALLBACK[hash(id) % FALLBACK.length]!;
  return {color: PALETTE[hash(id) % PALETTE.length]!, Icon};
}

/** The persona's color as a CSS variable, for its tab, chip and messages. */
export const tint = (id: string, name: string) => ({"--p": look(id, name).color}) as CSSProperties;

export function PersonaBadge({id, name, busy}: {id: string; name: string; busy?: boolean}) {
  const {color, Icon} = look(id, name);
  return (
    <span className="persona-initial" data-busy={busy} style={{"--p": color} as CSSProperties} title={name}>
      <Icon />
    </span>
  );
}
