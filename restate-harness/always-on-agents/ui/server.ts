// A small web app for the personas. The page talks to this server only; the
// server talks to Restate's ingress with the typed client. It exposes a fixed
// set of calls on the user's objects, not a proxy.
//
// How it stays current: the Profile has one `changes` read with a revision
// that moves whenever a persona's conversation, the approvals, the feed, the
// lobby or the board change. While any page is connected, this server polls
// it; each page holds a WebSocket and says which view it shows and how much of
// it it has. When the revision moves, this server pushes the team, and for
// that view only what's new.
import {readFile} from "node:fs/promises";
import {createServer, type IncomingMessage, type ServerResponse} from "node:http";
import {setTimeout as delay} from "node:timers/promises";
import {WebSocketServer, type WebSocket} from "ws";
import {connect, HttpCallError, rpc} from "@restatedev/restate-sdk-clients";
import type {Message} from "@restatedev/harness";
import {boardContract, taskStatus, type Task} from "../src/contracts/board.js";
import {lobbyContract, type LobbyMessage} from "../src/contracts/lobby.js";
import {personaContract} from "../src/contracts/persona.js";
import {appKind, ME, profileContract, type Changes, type FeedEntry, type Settings} from "../src/contracts/profile.js";

const ingress = connect({url: process.env.RESTATE_INGRESS_URL ?? "http://localhost:8080"});
const profile = ingress.client(profileContract, ME);
const lobby = ingress.client(lobbyContract, ME);
const board = ingress.client(boardContract, ME);
const persona = (id: string) => ingress.client(personaContract, id);

/** How often to read `changes` while any page is connected. */
const POLL_MS = 700;
/** How many messages a view opens with; older ones load on request. */
const TAIL = 40;
/** How many lobby messages this server keeps, as the lobby itself does. */
const ROOM_KEEP = 500;

// ---- What's read from Restate, kept for every connected page ----

type Conversation = {start: number; messages: Message[]};
const end = (c: Conversation) => c.start + c.messages.length;

let latest: {changes: Changes; at: number} | undefined;
let reading: Promise<Changes> | undefined;
const conversations = new Map<string, Conversation>();
let room: {start: number; messages: LobbyMessage[]} | undefined;
let settings: {revision: number; value: Settings} | undefined;
let tasks: {revision: number; value: Task[]} | undefined;
let feed: {lastFeed?: string; entries: FeedEntry[]} = {entries: []};
let provisioned: Promise<boolean> | undefined;

/** The team, set up the first time a page connects: Chief, the built-ins and the sample apps. */
function ensureTeam(): Promise<boolean> {
  provisioned ??= profile.provision({name: process.env.USER_NAME ?? ""}).catch((error) => {
    provisioned = undefined;
    throw error;
  });
  return provisioned;
}

/** The changes, read at most once per POLL_MS for all pages. */
function changes(maxAgeMs = POLL_MS): Promise<Changes> {
  if (latest && Date.now() - latest.at < maxAgeMs) return Promise.resolve(latest.changes);
  reading ??= profile
    .changes()
    .then((c) => {
      latest = {changes: c, at: Date.now()};
      return c;
    })
    .finally(() => (reading = undefined));
  return reading;
}

/** A persona's messages from `from` up to `count`, reading only past what's kept. */
async function messagesFrom(id: string, from: number, count: number | undefined) {
  let c = conversations.get(id);
  if (!c || from < c.start || from > end(c)) {
    c = {start: from, messages: []};
    conversations.set(id, c);
  }
  while (count === undefined || end(c) < count) {
    const page = await persona(id).history({from: end(c), limit: 100});
    const pageStart = page.next - page.messages.length;
    // Another request may have read some of the same page meanwhile.
    if (page.next > end(c)) c.messages.push(...page.messages.slice(end(c) - pageStart));
    if (count === undefined || page.messages.length < 100) break;
  }
  return c.messages.slice(from - c.start);
}

/** A persona's newest TAIL messages, for a view opening for the first time. */
async function tail(id: string, count: number | undefined) {
  const c = conversations.get(id);
  const from = count === undefined ? -1 : Math.max(0, count - TAIL);
  if (c && from >= c.start) return {start: from, messages: await messagesFrom(id, from, count)};
  const page = await persona(id).history({last: TAIL});
  const start = page.next - page.messages.length;
  conversations.set(id, {start, messages: [...page.messages]});
  return {start, messages: page.messages};
}

/** The lobby from `from` up to `count`; -1 for its newest TAIL. */
async function lobbyFrom(from: number, count: number) {
  const roomEnd = () => (room ? room.start + room.messages.length : 0);
  if (!room || (from >= 0 && from < room.start)) {
    const page = await lobby.read(from < 0 ? {limit: TAIL} : {from});
    room = {start: page.next - page.messages.length, messages: page.messages};
  }
  while (roomEnd() < count) {
    const page = await lobby.read({from: roomEnd()});
    if (!page.messages.length) break;
    room.messages.push(...page.messages.slice(roomEnd() - (page.next - page.messages.length)));
  }
  const start = from < 0 ? Math.max(room.start, count - TAIL) : from;
  const messages = room.messages.slice(start - room.start);
  // Keep the newest ROOM_KEEP: a page asking for older ones reads them again.
  const over = room.messages.length - ROOM_KEEP;
  if (over > 0) {
    room.messages.splice(0, over);
    room.start += over;
  }
  return {start, messages};
}

async function settingsAt(revision: number) {
  if (settings?.revision !== revision) settings = {revision, value: await profile.settings()};
  return settings.value;
}

/** The board's tasks as of its revision: read once per change, for all pages. */
async function tasksAt(revision: number) {
  if (tasks?.revision !== revision) tasks = {revision, value: (await board.list()).tasks};
  return tasks.value;
}

async function feedAt(lastFeed: string | undefined) {
  if (feed.lastFeed !== lastFeed || !feed.entries.length) feed = {lastFeed, entries: await profile.feed({limit: 50})};
  return feed.entries;
}

/** A persona on the team, so a request can't address any other object. */
async function knownPersona(id: unknown): Promise<string> {
  const known = (c: Changes) => c.personas.some((p) => p.id === id);
  if (typeof id === "string" && (known(await changes(10_000)) || known(await changes(0)))) return id;
  throw new BadRequest("Unknown persona");
}

// ---- Pushing to pages ----

/** A connected page: the view it shows, and what it has of it. */
type Page = {
  socket: WebSocket;
  /** A persona ID, "lobby", "board", "task:<id>", "feed", "approvals" or "you". */
  view: string;
  /** How much of the view the page has: a message count (-1: none), or the feed entry. */
  have: number | string;
  revision: number;
  welcomed?: boolean;
  /** The page's updates, one at a time, so a view change and a poll don't interleave. */
  queue: Promise<void>;
};
const pages = new Set<Page>();
let polling = false;

const send = (page: Page, message: unknown) => page.socket.send(JSON.stringify(message));

/** Pushes what the page lacks: the team if the revision moved, and its view past what it has. */
async function update(page: Page, c: Changes, opening = false) {
  const moved = page.revision !== c.revision;
  if (moved) {
    page.revision = c.revision;
    send(page, {
      type: "team",
      revision: c.revision,
      personas: c.personas.map(({id, name, primary, busy}) => ({id, name, primary, busy: !!busy})),
      approvals: c.approvals.map(({code, personaId, tool, input, expiresAt}) => ({code, personaId, tool, input, expiresAt})),
    });
  }
  if (page.view === "you") {
    if (moved || opening) send(page, {type: "settings", settings: await settingsAt(c.revision)});
    return;
  }
  if (page.view === "approvals") return;
  if (page.view === "lobby") {
    if (typeof page.have !== "number" || (page.have >= 0 && c.lobby <= page.have)) return;
    const {start, messages} = await lobbyFrom(page.have, c.lobby);
    send(page, {type: "lobby", start, messages});
    page.have = start + messages.length;
    return;
  }
  if (page.view === "board") {
    if (page.have === c.board) return;
    send(page, {type: "board", revision: c.board, tasks: await tasksAt(c.board)});
    page.have = c.board;
    return;
  }
  if (page.view.startsWith("task:")) {
    if (page.have === c.board) return;
    const found = await board.read({id: page.view.slice(5)});
    if (found) send(page, {type: "task", revision: c.board, ...found});
    page.have = c.board;
    return;
  }
  if (page.view === "feed") {
    const last = c.lastFeed ?? "";
    // Opening an empty feed: the page still needs to hear that it's empty.
    if (page.have === last && !(opening && last === "")) return;
    send(page, {type: "feed", last, entries: await feedAt(c.lastFeed)});
    page.have = last;
    return;
  }
  const p = c.personas.find((p) => p.id === page.view);
  if (!p || typeof page.have !== "number") return;
  const view = page.view;
  if (page.have < 0) {
    const {start, messages} = await tail(view, p.messages);
    send(page, {type: "conversation", id: view, start, messages});
    page.have = start + messages.length;
    return;
  }
  // A persona that hasn't reported a count yet: read once when the view opens.
  if (p.messages === undefined ? !opening : p.messages <= page.have) return;
  const messages = await messagesFrom(view, page.have, p.messages);
  if (!messages.length) return;
  send(page, {type: "conversation", id: view, start: page.have, messages});
  page.have += messages.length;
}

function enqueue(page: Page, work: () => Promise<void>) {
  page.queue = page.queue.then(work).catch((error) => {
    console.error(error);
    send(page, {type: "error", message: "Restate is unreachable"});
  });
}

/** Polls `changes` while any page is connected; stops with the last. */
async function poll() {
  if (polling) return;
  polling = true;
  try {
    while (pages.size) {
      try {
        const c = await changes(0);
        for (const page of pages) enqueue(page, () => update(page, c));
      } catch (error) {
        console.error(error);
      }
      await delay(POLL_MS);
    }
  } finally {
    polling = false;
  }
}

const sockets = new WebSocketServer({noServer: true, maxPayload: 4096});
sockets.on("connection", (socket: WebSocket) => {
  const page: Page = {socket, view: "", have: -1, revision: -1, queue: Promise.resolve()};
  pages.add(page);
  const ping = setInterval(() => socket.ping(), 25_000);
  socket.on("close", () => {
    clearInterval(ping);
    pages.delete(page);
  });
  socket.on("message", (data) => {
    let message: {type?: unknown; view?: unknown; have?: unknown};
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (message.type !== "view" || typeof message.view !== "string") return;
    const {view, have} = message;
    // The page tells what it has of the view it opens: only the rest comes back.
    enqueue(page, async () => {
      await ensureTeam();
      // Opening the lobby: every persona not in the room yet joins it.
      if (view === "lobby" && !page.welcomed) {
        page.welcomed = true;
        ingress.sendClient(lobbyContract, ME).welcome();
      }
      page.view = view;
      page.have = view === "feed" ? (typeof have === "string" ? have : "") : Number.isInteger(have) ? (have as number) : -1;
      await update(page, await changes(), true);
    });
  });
  void poll();
});

// ---- API ----

class BadRequest extends Error {}
type Body = Record<string, unknown>;
type Route = (input: {body: Body; url: URL}) => Promise<unknown>;

const text = (value: unknown, max = 4000) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new BadRequest("Expected text");
  return value.trim();
};
/** A page-made ID: a retry from a flaky connection reuses it, so Restate runs it once. */
const requestId = (value: unknown) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(value)) throw new BadRequest("Expected a request ID");
  return value;
};
const int = (value: string | null, fallback: number) => {
  const n = Number(value ?? fallback);
  return Number.isInteger(n) ? n : fallback;
};

const routes: Record<string, Route> = {
  /** Older messages, for scrolling up: the ones before `before`. */
  "GET /api/older": async ({url}) => {
    const id = await knownPersona(url.searchParams.get("persona"));
    const before = Math.max(0, int(url.searchParams.get("before"), 0));
    const from = Math.max(0, before - TAIL);
    const page = await persona(id).history({from, limit: before - from});
    return {start: from, messages: page.messages};
  },
  "POST /api/chat": async ({body}) =>
    persona(await knownPersona(body.persona)).chat(
      {text: text(body.text)},
      rpc.opts({idempotencyKey: `ui-chat-${requestId(body.id)}`}),
    ),
  "POST /api/interrupt": async ({body}) =>
    persona(await knownPersona(body.persona)).interrupt({reason: "Stopped by the user."}),
  "POST /api/lobby": async ({body}) =>
    lobby.post({from: "user", text: text(body.text), hops: 0}, rpc.opts({idempotencyKey: `ui-lobby-${requestId(body.id)}`})),
  "POST /api/task": async ({body}) =>
    board.create({
      title: text(body.title, 120),
      description: typeof body.description === "string" ? body.description.slice(0, 4000) : "",
      reporter: "user",
    }),
  "POST /api/task/comment": async ({body}) =>
    board.comment({id: text(body.id, 20), from: "user", text: text(body.text, 8000), hops: 0}),
  "POST /api/task/move": async ({body}) => {
    const status = taskStatus.safeParse(body.status);
    if (!status.success) throw new BadRequest("Expected backlog, doing or done");
    await board.move({id: text(body.id, 20), status: status.data, by: "user"});
    return {};
  },
  "POST /api/task/assign": async ({body}) => {
    await board.assign({id: text(body.id, 20), to: await knownPersona(body.to), by: "user"});
    return {};
  },
  "POST /api/connector": async ({body}) => {
    const kind = appKind.safeParse(body.kind);
    if (!kind.success) throw new BadRequest("Unknown connector");
    if (body.connected === true) await profile.connectApp({kind: kind.data});
    else await profile.disconnectApp({kind: kind.data});
    return {};
  },
  "POST /api/schedule/cancel": async ({body}) => profile.cancelSchedule({id: text(body.id, 80)}),
  "POST /api/rule": async ({body}) => {
    if (body.rule !== "allow" && body.rule !== "ask") throw new BadRequest("Expected allow or ask");
    await profile.setRule({tool: text(body.tool, 80), rule: body.rule});
    return {};
  },
  "POST /api/note/forget": async ({body}) => profile.note({key: text(body.key, 80)}),
  "POST /api/decide": async ({body}) => {
    const choice = body.choice;
    if (choice !== "once" && choice !== "always" && choice !== "deny") throw new BadRequest("Expected once, always or deny");
    return profile.decide({code: text(body.code, 64), choice}, rpc.opts({idempotencyKey: `ui-decide-${requestId(body.id)}`}));
  },
};

// ---- Serving ----

const page = await readFile(new URL("index.html", import.meta.url));

/** The bundled page (`npm run bundle`): app.js, app.css and their fonts. Only those names. */
const DIST = new URL("dist/", import.meta.url);
const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};
async function asset(pathname: string): Promise<{body: Buffer; type: string} | undefined> {
  const match = /^\/(app\.(?:js|css)|assets\/[A-Za-z0-9._-]+\.(?:woff2?))$/.exec(pathname);
  if (!match) return undefined;
  const name = match[1]!;
  const body = await readFile(new URL(name, DIST)).catch(() => undefined);
  if (!body) return undefined;
  return {body, type: TYPES[name.slice(name.lastIndexOf("."))]!};
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", "http://ui");
  const json = (status: number, value: unknown) =>
    response.writeHead(status, {"Content-Type": "application/json", "Cache-Control": "no-store"}).end(JSON.stringify(value ?? null));

  const file = request.method === "GET" ? await asset(url.pathname) : undefined;
  if (file) return response.writeHead(200, {"Content-Type": file.type, "Cache-Control": "no-cache"}).end(file.body);
  if (url.pathname === "/" && request.method === "GET")
    return response.writeHead(200, {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"}).end(page);

  const route = routes[`${request.method} ${url.pathname}`];
  if (!route) return json(404, {error: "Not found"});
  try {
    await ensureTeam();
    const body = request.method === "POST" ? parseBody(await readText(request)) : {};
    return json(200, await route({body, url}));
  } catch (error) {
    if (error instanceof BadRequest) return json(400, {error: error.message});
    // Restate's status for a handler's terminal error, such as an unknown task.
    if (error instanceof HttpCallError && error.status >= 400 && error.status < 500)
      return json(error.status, {error: error.responseText});
    console.error(error);
    return json(502, {error: "Restate is unreachable"});
  }
}

async function readText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new BadRequest("Too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseBody(raw: string): Body {
  try {
    const body: unknown = JSON.parse(raw || "{}");
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Body;
  } catch {}
  throw new BadRequest("Expected a JSON object");
}

const port = Number(process.env.UI_PORT ?? 3000);
const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    console.error(error);
    if (!response.headersSent) response.writeHead(error instanceof BadRequest ? 400 : 500);
    response.end();
  });
});
server.on("upgrade", (request, socket, head) => {
  if (new URL(request.url ?? "/", "http://ui").pathname !== "/ws") {
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    return;
  }
  sockets.handleUpgrade(request, socket, head, (ws) => sockets.emit("connection", ws));
});
server.listen(port, () => console.log(`UI on http://localhost:${port}`));
