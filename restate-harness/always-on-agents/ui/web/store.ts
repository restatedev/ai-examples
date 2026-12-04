// The page's state: each view kept in memory, one WebSocket to the server.
// The page tells the server which view it shows and how many of its messages
// it has; the server pushes only what's new. Sending, approving and loading
// older messages are plain requests.
import type {LobbyMessage} from "../../src/contracts/lobby.js";
import type {Task, TaskComment, TaskStatus} from "../../src/contracts/board.js";
import type {Settings} from "../../src/contracts/profile.js";

export type ToolResult = {status?: string; message?: string} | unknown;
export type Message =
  | {role: "user"; content: string}
  | {
      role: "assistant";
      content: string;
      calls?: {id: string; name: string; input: unknown}[];
    }
  | {role: "tool"; callId: string; name: string; result: ToolResult};

export type PersonaInfo = {id: string; name: string; primary: boolean; busy: boolean};
export type Approval = {
  code: string;
  personaId: string;
  tool: string;
  input: unknown;
  expiresAt: number;
};
export type FeedEntry = {id: string; at: number; personaId?: string; kind: string; text: string};
export type Pending = {id: string; text: string; at: number};
export type {LobbyMessage, Settings, Task, TaskComment, TaskStatus};
export type View = {start: number; messages?: Message[]; pending: Pending[]};

export type State = {
  connected: boolean;
  revision: number;
  personas: PersonaInfo[];
  approvals: Approval[];
  tab: string;
  views: Record<string, View>;
  /** `loaded`: the server has sent it once, even if empty. */
  feed: {last: string; entries: FeedEntry[]; loaded: boolean};
  lobby: {start: number; messages?: LobbyMessage[]; pending: Pending[]};
  /** The task board, as of its revision; -1 until the server sends it. */
  board: {revision: number; tasks: Task[]};
  /** Each task opened, with its conversation, as of the board's revision. */
  tasks: Record<string, {revision: number; task: Task; comments: TaskComment[]}>;
  settings?: Settings;
  /** Something went wrong out of view: shown until things work again. */
  error?: string;
};

let state: State = {
  connected: false,
  revision: -1,
  personas: [],
  approvals: [],
  // You land in the lobby, whatever you looked at last.
  tab: "lobby",
  views: {},
  feed: {last: "", entries: [], loaded: false},
  lobby: {start: 0, pending: []},
  board: {revision: -1, tasks: []},
  tasks: {},
};

// ---- Subscriptions, for useSyncExternalStore ----
const listeners = new Set<() => void>();
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const snapshot = () => state;
function change(next: Partial<State>) {
  state = {...state, ...next};
  for (const listener of listeners) listener();
}
function changeView(id: string, update: (view: View) => View) {
  const view = state.views[id] ?? {start: 0, pending: []};
  change({views: {...state.views, [id]: update(view)}});
}

export const uid = () => crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);

// ---- Requests ----
async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body ? {"Content-Type": "application/json"} : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const value = await response.json().catch(() => null);
  if (!response.ok) throw new Error(value?.error ?? `HTTP ${response.status}`);
  return value as T;
}

// ---- The socket ----
let socket: WebSocket | undefined;
let retry = 0;

function have(tab: string): number | string {
  if (tab === "feed") return state.feed.last;
  if (tab === "board") return state.board.revision;
  if (tab.startsWith("task:")) return state.tasks[tab.slice(5)]?.revision ?? -1;
  if (tab === "lobby") return state.lobby.messages ? state.lobby.start + state.lobby.messages.length : -1;
  const view = state.views[tab];
  return view?.messages ? view.start + view.messages.length : -1;
}

/** Tells the server what this page shows and has; it sends the rest. */
function tell() {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type: "view", view: state.tab, have: have(state.tab)}));
}

export function connect() {
  if (document.hidden || socket) return;
  const s = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket = s;
  s.onopen = () => {
    retry = 0;
    change({connected: true});
    tell();
  };
  s.onmessage = (event) => apply(JSON.parse(String(event.data)));
  s.onclose = () => {
    if (socket === s) socket = undefined;
    change({connected: false});
    if (document.hidden) return;
    // The server restarted: reconnect, backing off.
    setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
  };
}

export function disconnect() {
  socket?.close();
}

type ServerMessage =
  | {type: "team"; revision: number; personas: PersonaInfo[]; approvals: Approval[]}
  | {type: "feed"; last: string; entries: FeedEntry[]}
  | {type: "conversation"; id: string; start: number; messages: Message[]}
  | {type: "lobby"; start: number; messages: LobbyMessage[]}
  | {type: "board"; revision: number; tasks: Task[]}
  | {type: "task"; revision: number; task: Task; comments: TaskComment[]}
  | {type: "settings"; settings: Settings}
  | {type: "error"; message: string};

/** Whether the error shown is the server's: it goes away once the server answers again. */
let serverError = false;

function apply(message: ServerMessage) {
  if (serverError && message.type !== "error") {
    serverError = false;
    change({error: undefined});
  }
  if (message.type === "team") {
    change({revision: message.revision, personas: message.personas, approvals: message.approvals});
    const {tab, personas} = state;
    if (!tab || (!VIEWS.has(tab) && !tab.startsWith("task:") && !personas.some((p) => p.id === tab))) select("lobby");
  } else if (message.type === "feed") {
    change({feed: {last: message.last, entries: message.entries, loaded: true}});
  } else if (message.type === "conversation") {
    changeView(message.id, (view) => {
      const end = view.messages ? view.start + view.messages.length : -1;
      // The first page, or a gap: take it whole. Otherwise it continues what's here.
      const fresh = !view.messages || message.start !== end;
      const messages = fresh ? message.messages : [...view.messages!, ...message.messages];
      const start = fresh ? message.start : view.start;
      // A sent message shows as pending until the persona has it.
      const texts = new Set(messages.map(userText).filter(Boolean));
      const pending = view.pending.filter((p) => !texts.has(p.text) && Date.now() - p.at < 120_000);
      return {start, messages, pending};
    });
  } else if (message.type === "lobby") {
    const room = state.lobby;
    const end = room.messages ? room.start + room.messages.length : -1;
    const fresh = !room.messages || message.start !== end;
    const messages = fresh ? message.messages : [...room.messages!, ...message.messages];
    const mine = new Set(messages.filter((m) => m.from === "user").map((m) => m.text));
    change({
      lobby: {
        start: fresh ? message.start : room.start,
        messages,
        pending: room.pending.filter((p) => !mine.has(p.text) && Date.now() - p.at < 120_000),
      },
    });
  } else if (message.type === "board") {
    change({board: {revision: message.revision, tasks: message.tasks}});
  } else if (message.type === "task") {
    const {revision, task, comments} = message;
    change({tasks: {...state.tasks, [task.id]: {revision, task, comments}}});
  } else if (message.type === "settings") {
    change({settings: message.settings});
  } else if (message.type === "error") {
    serverError = true;
    change({error: message.message});
  }
}

/** The views that aren't a persona. */
export const VIEWS = new Set(["lobby", "board", "approvals", "feed", "you"]);

// ---- Actions ----
export function select(tab: string) {
  if (tab === state.tab) return;
  change({tab});
  tell();
}

export async function send(personaId: string, text: string) {
  const pending: Pending = {id: uid(), text, at: Date.now()};
  changeView(personaId, (view) => ({...view, pending: [...view.pending, pending]}));
  try {
    await api("POST", "/api/chat", {persona: personaId, text, id: pending.id});
  } catch (error) {
    changeView(personaId, (view) => ({...view, pending: view.pending.filter((p) => p !== pending)}));
    throw error;
  }
}

export async function postLobby(text: string) {
  const pending: Pending = {id: uid(), text, at: Date.now()};
  change({lobby: {...state.lobby, pending: [...state.lobby.pending, pending]}});
  try {
    await api("POST", "/api/lobby", {text, id: pending.id});
  } catch (error) {
    change({lobby: {...state.lobby, pending: state.lobby.pending.filter((p) => p !== pending)}});
    throw error;
  }
}

export const createTask = (title: string, description: string) => api<string>("POST", "/api/task", {title, description});
export const commentTask = (id: string, text: string) => api("POST", "/api/task/comment", {id, text});
export const moveTask = (id: string, status: TaskStatus) => api("POST", "/api/task/move", {id, status});
export const assignTask = (id: string, to: string) => api("POST", "/api/task/assign", {id, to});

export const dismissError = () => change({error: undefined});
export const setConnector = (kind: string, connected: boolean) => api("POST", "/api/connector", {kind, connected});
export const cancelSchedule = (id: string) => api("POST", "/api/schedule/cancel", {id});
export const setRule = (tool: string, rule: "allow" | "ask") => api("POST", "/api/rule", {tool, rule});
export const forgetNote = (key: string) => api("POST", "/api/note/forget", {key});

export const stop = (personaId: string) => api<boolean>("POST", "/api/interrupt", {persona: personaId});

export const decide = (code: string, choice: "once" | "always" | "deny") =>
  api<string>("POST", "/api/decide", {code, choice, id: uid()});

export async function loadOlder(personaId: string) {
  const view = state.views[personaId];
  if (!view?.messages || view.start === 0) return;
  const page = await api<{start: number; messages: Message[]}>(
    "GET",
    `/api/older?persona=${encodeURIComponent(personaId)}&before=${view.start}`,
  );
  changeView(personaId, (v) =>
    v.messages && page.start + page.messages.length === v.start
      ? {...v, start: page.start, messages: [...page.messages, ...v.messages]}
      : v,
  );
}

/** The text of a message the user sent: a chat, or a chat a running turn took as steering. */
export function userText(message: Message): string | undefined {
  if (message.role !== "user") return undefined;
  const chat = /^\[chat\]\s*/.exec(message.content);
  if (chat) return message.content.slice(chat[0].length);
  try {
    const note = JSON.parse(message.content);
    if (note?.type === "steering") return String(note.message);
  } catch {}
  return undefined;
}

// Disconnect while the page is in the background, so nothing is polled for
// it; catch up when it's back.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) disconnect();
  else connect();
});
