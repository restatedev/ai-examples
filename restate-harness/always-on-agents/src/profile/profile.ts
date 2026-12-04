// The Profile object. It only changes state and sends messages: it never waits
// on a persona. Personas call it and wait for the answer, so if it waited on
// them, the two could wait on each other forever.
import * as restate from "@restatedev/restate-sdk-gen";
import {SendOpts, TerminalError} from "@restatedev/restate-sdk";
import {lobbyContract} from "../contracts/lobby.js";
import {personaContract, type Work} from "../contracts/persona.js";
import {
  anyGrant,
  profileContract,
  type AppKind,
  type Card,
  type Facts,
  type FeedEntry,
  type Persona,
  type PersonaRevision,
  type Routine,
  type RoutineSpec,
  type Rule,
  type Snapshot,
  type Trigger,
} from "../contracts/profile.js";
import {worldContract} from "../contracts/world.js";
import {checkNote} from "../persona/memory.js";
import {sampleWorld} from "../world/fixtures.js";
import {BUILTINS, CONNECTORS, RESERVED} from "./builtins.js";
import {nextTime} from "./schedule.js";

/** An approval nobody answers is a no after this long. */
const APPROVAL_TTL_MS = 30 * 60_000;
/** The feed keeps at least this many entries; older chunks are deleted. */
const FEED_SIZE = 100;
/** Entries per chunk: an event rewrites one chunk, never the whole feed. */
const CHUNK = 20;
/** Enough chunks to always hold FEED_SIZE entries, plus the one being filled. */
const KEEP_CHUNKS = Math.ceil(FEED_SIZE / CHUNK) + 1;
/** The feed keeps the gist of an answer; the full one is in the persona's conversation. */
const ENTRY_CHARS = 280;
/** How many finished tasks every persona sees, as the team's recent work. */
const RECENT = 8;

type FeedMeta = {next: number; first: number; lastId?: string};

// Each piece of the profile is its own small state key; the feed's chunks are `feed/<i>`.
type State = {
  facts: Facts;
  personas: Record<string, Persona>;
  apps: AppKind[];
  routines: Record<string, Routine>;
  triggers: Record<string, Trigger>;
  rules: Record<string, Rule>;
  /** The feed's chunks: how many entries were ever written, the oldest kept chunk, the last ID. */
  "feed/meta": FeedMeta;
  /** The team's latest finished work: what every persona sees. */
  recent: Snapshot["recent"];
  approvals: Record<string, Card>;
  notes: Record<string, string>;
  /** Where each persona's conversation stands, as it last reported. */
  revisions: Record<string, PersonaRevision>;
  /** Goes up with every change a `changes` consumer sees. Never reset. */
  revision: number;
  /** How many messages the lobby has had, as it last reported. */
  lobby: number;
  /** The task board's revision, as it last reported. */
  board: number;
};

/** The keys that every invocation gets up front: all small. The feed's chunks load when read. */
const PRELOAD: (keyof State)[] = [
  "facts",
  "personas",
  "apps",
  "routines",
  "triggers",
  "rules",
  "approvals",
  "notes",
  "revisions",
  "revision",
  "lobby",
  "board",
  "feed/meta",
  "recent",
];

const get = <K extends keyof State>(key: K) => restate.sharedState().get<State[K]>(key);
const set = <K extends keyof State>(key: K, value: State[K]) => restate.state().set(key, value);
function* update<K extends keyof State>(key: K, empty: State[K], change: (v: State[K]) => void) {
  const value = (yield* get(key)) ?? empty;
  change(value);
  set(key, value);
  yield* bump();
}
/** Moves the revision that `changes` consumers poll. */
function* bump() {
  set("revision", ((yield* get("revision")) ?? 0) + 1);
}

// ---- The feed: chunked, so appending never rewrites the whole history ----

const chunkKey = (i: number) => `feed/${i}`;
const readChunk = (i: number) => restate.sharedState().get<FeedEntry[]>(chunkKey(i));

/** The gist of a finished task, for every persona's prompt. */
const gist = ({personaId, at, text}: FeedEntry) => ({personaId, at, text: text.split("\n")[0]!.slice(0, 160)});
const finished = (e: FeedEntry) => e.kind === "done" || e.kind === "update";
const trimmed = (e: FeedEntry): FeedEntry =>
  e.text.length > ENTRY_CHARS ? {...e, text: `${e.text.slice(0, ENTRY_CHARS - 1)}…`} : e;

/** Appends to the newest chunk, and deletes chunks older than the feed keeps. */
function* appendFeed(entry: FeedEntry) {
  const meta = (yield* get("feed/meta")) ?? {next: 0, first: 0};
  const i = Math.floor(meta.next / CHUNK);
  const chunk = meta.next % CHUNK === 0 ? [] : ((yield* readChunk(i)) ?? []);
  chunk.push(trimmed(entry));
  restate.state().set(chunkKey(i), chunk);
  meta.next += 1;
  meta.lastId = entry.id;
  while (i - meta.first + 1 > KEEP_CHUNKS) restate.state().clear(chunkKey(meta.first++));
  set("feed/meta", meta);
  if (finished(entry)) set("recent", [...((yield* get("recent")) ?? []), gist(entry)].slice(-RECENT));
  yield* bump();
}

/** The newest `limit` entries, oldest first: from the newest chunks back. */
function* readFeed(limit: number): restate.Operation<FeedEntry[]> {
  const meta = yield* get("feed/meta");
  if (!meta) return [];
  const out: FeedEntry[] = [];
  for (let i = Math.floor((meta.next - 1) / CHUNK); i >= meta.first && out.length < limit; i--)
    out.unshift(...((yield* readChunk(i)) ?? []));
  return out.slice(-limit);
}

function* publish(input: Omit<FeedEntry, "id" | "at">) {
  yield* appendFeed({...input, id: restate.rand().uuidv4(), at: yield* restate.date().now()});
}

// ---- The team ----

/** The team: the stored personas, and the built-ins next to them. */
function* team(): restate.Operation<Persona[]> {
  const stored = Object.values((yield* get("personas")) ?? {}).map((p) => ({
    ...p,
    grants: p.grants.filter((g) => anyGrant.safeParse(g).success),
  }));
  return [...stored, ...BUILTINS.filter((b) => !stored.some((p) => p.id === b.id))];
}

/** Created personas can't take a built-in's or a view's ID. */
function checkId(id: string) {
  if (RESERVED.has(id)) throw new TerminalError(`${id} is taken: pick another ID.`);
}

/** One way: the profile never waits for a persona. The work's ID makes a resend a no-op. */
function send(personaId: string, work: Work) {
  restate.sendClient(personaContract, personaId).deliver(work, SendOpts.from({idempotencyKey: work.id}));
}

export const profile = restate.implement(profileContract, {
  handlers: {
    *setup(input) {
      // Turns waiting on an approval get a no, instead of waiting forever.
      for (const card of Object.values((yield* get("approvals")) ?? {}))
        restate.invocation(card.invocationId).signal(card.signalName).resolve(false);
      // Old timers find their routine gone, or a new token, and do nothing.
      for (const key of ["routines", "triggers", "approvals", "rules", "notes"] as const)
        restate.state().clear(key);
      set("facts", input.facts);
      set("personas", Object.fromEntries(input.personas.map((p) => [p.id, p])));
      set("apps", input.apps);
      set("triggers", Object.fromEntries(input.triggers.map((t) => [t.id, t])));
      yield* bump();
      for (const spec of input.routines) yield* schedule(spec);
      const me = restate.handlerRequest().key!;
      restate.sendClient(worldContract, me).seed(sampleWorld);
      restate.sendClient(lobbyContract, me).welcome();
    },
    *provision({name}) {
      if (yield* get("facts")) return false;
      const me = restate.handlerRequest().key!;
      set("facts", {name});
      set("personas", {
        chief: {
          id: "chief",
          name: "Chief",
          role:
            `${name || "The user"}'s chief of staff. Runs their day, and builds their team: when ` +
            "they want help with something no teammate covers, creates a persona for it.",
          grants: [],
          primary: true,
        },
      });
      set("apps", ["web"]);
      yield* bump();
      // Sample apps to try connectors on, and everyone into the lobby.
      restate.sendClient(worldContract, me).seed(sampleWorld);
      restate.sendClient(lobbyContract, me).welcome();
      return true;
    },
    *upsertPersona(p) {
      checkId(p.id);
      const isNew = !(yield* get("personas"))?.[p.id];
      yield* update("personas", {}, (all) => (all[p.id] = p));
      // A new persona joins the lobby. One way: the Profile never waits.
      if (isNew) restate.sendClient(lobbyContract, restate.handlerRequest().key!).join({personaId: p.id});
    },
    *removePersona({id}) {
      checkId(id);
      yield* update("personas", {}, (all) => delete all[id]);
      yield* update("revisions", {}, (all) => delete all[id]);
      // Its routines and triggers go with it; their timers find nothing and stop.
      yield* update("routines", {}, (all) => {
        for (const [k, r] of Object.entries(all)) if (r.personaId === id) delete all[k];
      });
      yield* update("triggers", {}, (all) => {
        for (const [k, t] of Object.entries(all)) if (t.personaId === id) delete all[k];
      });
    },
    *connectApp({kind}) {
      yield* update("apps", [], (apps) => apps.includes(kind) || apps.push(kind));
    },
    *disconnectApp({kind}) {
      yield* update("apps", [], (apps) => {
        const i = apps.indexOf(kind);
        if (i >= 0) apps.splice(i, 1);
      });
    },
    *addTrigger(t) {
      yield* update("triggers", {}, (all) => (all[t.id] = t));
    },
    *removeTrigger({id}) {
      const had = Boolean((yield* get("triggers"))?.[id]);
      yield* update("triggers", {}, (all) => delete all[id]);
      return had;
    },
    *setRule({tool, rule}) {
      yield* update("rules", {}, (all) => (all[tool] = rule));
    },

    *note({key, note}) {
      const notes = (yield* get("notes")) ?? {};
      const result = checkNote(notes, key, note);
      if (note === undefined) delete notes[key];
      else notes[key] = note;
      set("notes", notes);
      yield* bump();
      return result;
    },

    // ---- Routines: durable timers, as delayed messages to this object ----

    *schedule(spec) {
      const routine = yield* schedule(spec);
      return {id: routine.id, nextAt: new Date(routine.nextAt).toISOString()};
    },
    *cancelSchedule({id}) {
      const had = Boolean((yield* get("routines"))?.[id]);
      // The timer still fires, finds nothing, and stops.
      yield* update("routines", {}, (all) => delete all[id]);
      return {cancelled: had};
    },
    *runNow({id}) {
      const routine = (yield* get("routines"))?.[id];
      if (routine) yield* deliverRoutine(routine, yield* restate.date().now());
    },
    *fire({id, token}) {
      const routines = (yield* get("routines")) ?? {};
      const routine = routines[id];
      // Cancelled or replaced since this timer was set.
      if (!routine || routine.token !== token) return;
      yield* deliverRoutine(routine, routine.nextAt);
      if ("once" in routine.when) delete routines[id];
      else {
        const now = yield* restate.date().now();
        routine.nextAt = nextTime(routine.when, Math.max(now, routine.nextAt));
        arm(routine, now);
      }
      set("routines", routines);
      yield* bump();
    },

    // ---- Revisions: what changed, for the UI to poll ----

    *changed({personaId, ...change}) {
      yield* update("revisions", {}, (all) => {
        // Reports can arrive out of order: keep the newest.
        if (change.revision > (all[personaId]?.revision ?? 0)) all[personaId] = change;
      });
    },
    *lobbyChanged({messages}) {
      if (messages <= ((yield* get("lobby")) ?? 0)) return;
      set("lobby", messages);
      yield* bump();
    },
    *boardChanged({revision}) {
      if (revision <= ((yield* get("board")) ?? 0)) return;
      set("board", revision);
      yield* bump();
    },

    // ---- Events and outputs ----

    *ingest(event) {
      const where = event.channel ? ` in #${event.channel}` : "";
      for (const t of Object.values((yield* get("triggers")) ?? {})) {
        if (t.source !== event.source) continue;
        if (t.channel && t.channel !== event.channel) continue;
        if (t.phrase && !event.text.toLowerCase().includes(t.phrase.toLowerCase())) continue;
        // The delivery ID makes the work's ID: a redelivered event is a no-op.
        send(t.personaId, {
          id: `${event.id}:${t.id}`,
          kind: "event",
          text: `[${event.source}${where} from ${event.actor ?? "someone"}] ${event.text}\n${t.instruction}`.trim(),
        });
        yield* publish({personaId: t.personaId, kind: "event", text: event.text});
      }
    },
    *publish(entry) {
      yield* publish(entry);
    },

    // ---- Approvals: a card, the user's answer, and an expiry ----

    *openApproval(request) {
      // A saved "always allow" skips the card.
      if ((yield* get("rules"))?.[request.tool] === "allow") return {allowed: true as const};
      const {code} = request;
      const now = yield* restate.date().now();
      yield* update("approvals", {}, (all) => (all[code] = {...request, expiresAt: now + APPROVAL_TTL_MS}));
      // The expiry is a delayed message to this object: whichever comes first, it or the answer, wins.
      restate
        .sendClient(profileContract, restate.handlerRequest().key!)
        .expireApproval({code}, SendOpts.from({delay: {milliseconds: APPROVAL_TTL_MS}}));
      yield* publish({
        personaId: request.personaId,
        kind: "decision",
        code,
        text: `May I run ${request.tool}? ${JSON.stringify(request.input)}`,
      });
      return {code};
    },
    *decide({code, choice}) {
      const card = (yield* get("approvals"))?.[code];
      if (!card) return `Nothing waits for ${code}: it was answered or it expired.`;
      const approved = choice !== "deny";
      // Resolve the signal the persona's turn waits on: the turn resumes.
      restate.invocation(card.invocationId).signal(card.signalName).resolve(approved);
      yield* update("approvals", {}, (all) => delete all[code]);
      if (choice === "always") yield* update("rules", {}, (all) => (all[card.tool] = "allow"));
      const kind = approved ? "approved" : "denied";
      const always = choice === "always" ? `; ${card.tool} is always allowed from now on` : "";
      yield* publish({personaId: card.personaId, kind, text: `${card.tool} ${kind}${always}.`});
      return `${kind}${always}`;
    },
    *expireApproval({code}) {
      const card = (yield* get("approvals"))?.[code];
      if (!card) return;
      restate.invocation(card.invocationId).signal(card.signalName).resolve(false);
      yield* update("approvals", {}, (all) => delete all[code]);
      yield* publish({personaId: card.personaId, kind: "expired", text: `No answer on ${code}.`});
    },
    *closeApproval({code}) {
      yield* update("approvals", {}, (all) => delete all[code]);
    },

    // ---- Reads: shared handlers, so they answer while anything else runs ----

    *snapshot() {
      return {
        facts: (yield* get("facts")) ?? {name: ""},
        personas: yield* team(),
        apps: (yield* get("apps")) ?? [],
        notes: (yield* get("notes")) ?? {},
        recent: (yield* get("recent")) ?? [],
      };
    },
    *changes() {
      const revisions = (yield* get("revisions")) ?? {};
      return {
        revision: (yield* get("revision")) ?? 0,
        personas: (yield* team()).map(({id, name, primary}) => ({id, name, primary, ...revisions[id]})),
        approvals: Object.values((yield* get("approvals")) ?? {}),
        lastFeed: (yield* get("feed/meta"))?.lastId,
        lobby: (yield* get("lobby")) ?? 0,
        board: (yield* get("board")) ?? 0,
      };
    },
    *settings() {
      const personas = yield* team();
      const apps = (yield* get("apps")) ?? [];
      return {
        facts: (yield* get("facts")) ?? {name: ""},
        personas,
        connectors: (Object.keys(CONNECTORS) as AppKind[]).map((kind) => ({
          kind,
          ...CONNECTORS[kind],
          connected: apps.includes(kind),
          usedBy: personas.filter((p) => p.grants.includes(kind)).map((p) => p.id),
        })),
        triggers: Object.values((yield* get("triggers")) ?? {}),
        rules: (yield* get("rules")) ?? {},
        notes: (yield* get("notes")) ?? {},
        routines: yield* routinesShown(),
      };
    },
    *feed(input) {
      return yield* readFeed(input?.limit ?? FEED_SIZE);
    },
    *schedules() {
      return yield* routinesShown();
    },
    *approvals() {
      return Object.values((yield* get("approvals")) ?? {});
    },
  },
  options: {
    // Only the small keys come with every call; the feed's chunks load when read.
    state: {preload: PRELOAD},
    handlers: {
      snapshot: {shared: true},
      changes: {shared: true},
      settings: {shared: true},
      feed: {shared: true},
      schedules: {shared: true},
      approvals: {shared: true},
    },
  },
});

/** Creates or replaces a routine, and sets its timer. */
function* schedule(spec: RoutineSpec): restate.Operation<Routine> {
  const now = yield* restate.date().now();
  const routine: Routine = {
    id: spec.id ?? `r-${restate.rand().uuidv4().slice(0, 8)}`,
    personaId: spec.personaId,
    instruction: spec.instruction,
    when: spec.when,
    // A new token retires the old timer, if this replaces a routine.
    token: restate.rand().uuidv4(),
    nextAt: nextTime(spec.when, now),
  };
  yield* update("routines", {}, (all) => (all[routine.id] = routine));
  arm(routine, now);
  return routine;
}

/** The timer is a delayed message to this same profile: no process waits for it. */
function arm(routine: Routine, now: number) {
  restate
    .sendClient(profileContract, restate.handlerRequest().key!)
    .fire(
      {id: routine.id, token: routine.token},
      SendOpts.from({delay: {milliseconds: Math.max(0, routine.nextAt - now)}}),
    );
}

function* deliverRoutine(routine: Routine, at: number): restate.Operation<void> {
  send(routine.personaId, {id: `${routine.id}@${at}`, kind: "routine", text: routine.instruction});
  yield* publish({personaId: routine.personaId, kind: "routine", text: routine.instruction});
}

/** The routines, with their next run readable. */
function* routinesShown() {
  return Object.values((yield* get("routines")) ?? {}).map((r) => ({...r, next: new Date(r.nextAt).toISOString()}));
}
