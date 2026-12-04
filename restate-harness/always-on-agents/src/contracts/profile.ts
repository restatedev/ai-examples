// A user's account: the personas, the apps they may use, routines and
// triggers, approval rules, the activity feed and pending approvals. One
// virtual object per user owns all of it, so every change is serialized
// without locks.
import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

/** The sample apps a persona can be granted. */
export const appKind = z.enum(["github", "web"]);
export type AppKind = z.infer<typeof appKind>;
/** What a created persona may be granted: apps, and parallel web research. */
export const grant = z.enum([...appKind.options, "research"]);
/** Also the built-ins' own: `admin` manages the setup, `schedule` the routines. */
export const anyGrant = z.enum([...grant.options, "admin", "schedule"]);
export type Grant = z.infer<typeof anyGrant>;

export const persona = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
  name: z.string(),
  role: z.string().describe("The persona's job, in its own words: its instructions."),
  grants: z.array(anyGrant),
  /** The primary persona coordinates the others: only it can ask them for work. */
  primary: z.boolean().default(false),
});
export type Persona = z.infer<typeof persona>;

export const when = z.union([
  z.object({once: z.object({inMinutes: z.number().min(1)})}),
  z.object({every: z.object({minutes: z.number().int().min(5)})}),
  z.object({
    daily: z.object({
      hour: z.number().int().min(0).max(23),
      minute: z.number().int().min(0).max(59),
      weekdaysOnly: z.boolean().default(false),
    }),
  }),
]);
export type When = z.infer<typeof when>;

export const routineSpec = z.object({
  id: z.string().optional(),
  personaId: z.string(),
  instruction: z.string(),
  when: when.describe("UTC. `once` for a one-off follow-up."),
});
export type RoutineSpec = z.infer<typeof routineSpec>;
export type Routine = Required<RoutineSpec> & {token: string; nextAt: number};

/** Wakes a persona when an event from a connected app matches. */
export const trigger = z.object({
  id: z.string(),
  personaId: z.string(),
  source: z.string().describe("The app the event comes from, such as slack or github."),
  channel: z.string().optional(),
  phrase: z.string().optional().describe("Fires only when the text contains this."),
  instruction: z.string().default(""),
});
export type Trigger = z.infer<typeof trigger>;

/** Something that happened in a connected app. */
export const appEvent = z.object({
  id: z.string().describe("The delivery ID: also the idempotency key."),
  source: z.string(),
  actor: z.string().optional(),
  channel: z.string().optional(),
  text: z.string(),
});
export type AppEvent = z.infer<typeof appEvent>;

export type Facts = {name: string};
export type Rule = "allow" | "ask";

export type FeedKind =
  | "started"
  | "update"
  | "done"
  | "failed"
  | "decision"
  | "approved"
  | "denied"
  | "expired"
  | "event"
  | "routine"
  | "quiet";
export type FeedEntry = {
  id: string;
  at: number;
  personaId?: string;
  kind: FeedKind;
  text: string;
  /** An approval card's code. */
  code?: string;
};

/** An approval card: a persona's turn waits on `signalName` until the user answers. */
export type Card = {
  code: string;
  personaId: string;
  tool: string;
  input: unknown;
  invocationId: string;
  signalName: string;
  expiresAt: number;
};

/** What a persona's turn reads when it starts. */
export type Snapshot = {
  facts: Facts;
  personas: Persona[];
  apps: AppKind[];
  /** What every persona should know about the user, in every prompt. */
  notes: Record<string, string>;
  /** The team's latest finished work, newest last: every persona knows what's been going on. */
  recent: {personaId?: string; at: number; text: string}[];
};

/** Everything on the user's page: the setup Support manages, and Scheduler's routines. */
export type Settings = {
  facts: Facts;
  personas: Persona[];
  connectors: {kind: AppKind; name: string; does: string; connected: boolean; usedBy: string[]}[];
  triggers: Trigger[];
  rules: Record<string, Rule>;
  notes: Record<string, string>;
  routines: (Routine & {next: string})[];
};

/** Where a persona's own conversation stands, as the persona last reported it. */
export type PersonaRevision = {
  /** Goes up with every report; the Profile keeps the highest, whatever order they arrive in. */
  revision: number;
  /** How many messages the persona's conversation holds: `Persona.history` reads past it. */
  messages: number;
  busy: boolean;
};

/**
 * The one place a consumer polls. `revision` goes up whenever any of it
 * changes; then it fetches only what's new: a persona's messages past the
 * count it has, or the feed past the entry it has.
 */
export type Changes = {
  revision: number;
  personas: (Pick<Persona, "id" | "name" | "primary"> & Partial<PersonaRevision>)[];
  approvals: Card[];
  /** The newest feed entry's ID. */
  lastFeed?: string;
  /** How many messages the lobby has had. */
  lobby: number;
  /** The task board's revision: it moves with every change to a task. */
  board: number;
};

export const setupInput = z.object({
  facts: z.object({name: z.string()}),
  personas: z.array(persona),
  apps: z.array(appKind),
  routines: z.array(routineSpec),
  triggers: z.array(trigger),
});
export type SetupInput = z.infer<typeof setupInput>;

const json = <I, O>(opts?: {description?: string}) => restate.iface.json<I, O>(opts);
const read = <I, O>() => restate.iface.shared.json<I, O>();

export const profileContract = restate.iface.object("Profile", {
  // Configuration.
  setup: restate.iface.schemas({input: setupInput, description: "Replace the whole profile."}),
  /** A new user's team: Chief, the built-ins and the sample apps. Then a no-op. */
  provision: json<{name: string}, boolean>(),
  upsertPersona: json<Persona, void>(),
  removePersona: json<{id: string}, void>(),
  connectApp: json<{kind: AppKind}, void>(),
  disconnectApp: json<{kind: AppKind}, void>(),
  addTrigger: json<Trigger, void>(),
  removeTrigger: json<{id: string}, boolean>(),
  setRule: json<{tool: string; rule: Rule}, void>(),

  // Notes for the whole team. Without `note`, forgets it.
  note: json<{key: string; note?: string}, string>(),

  // Routines: the user's, and the ones Scheduler sets up.
  schedule: json<RoutineSpec, {id: string; nextAt: string}>(),
  cancelSchedule: json<{id: string}, {cancelled: boolean}>(),
  runNow: json<{id: string}, void>(),
  fire: json<{id: string; token: string}, void>({description: "A routine's timer. Internal."}),

  // Personas, the lobby and the board report each change; consumers poll `changes`.
  changed: json<PersonaRevision & {personaId: string}, void>({description: "Internal."}),
  lobbyChanged: json<{messages: number}, void>({description: "Internal."}),
  boardChanged: json<{revision: number}, void>({description: "Internal."}),

  // Events and outputs.
  ingest: restate.iface.schemas({input: appEvent, description: "An event from a connected app."}),
  publish: json<Omit<FeedEntry, "id" | "at">, void>(),

  // Approvals: one place decides, so an answer and the expiry can't both win.
  openApproval: json<Omit<Card, "expiresAt">, {allowed: true} | {code: string}>(),
  decide: json<{code: string; choice: "once" | "always" | "deny"}, string>(),
  expireApproval: json<{code: string}, void>({description: "Internal."}),
  closeApproval: json<{code: string}, void>({description: "Internal."}),

  // Reads, while anything else runs.
  snapshot: read<void, Snapshot>(),
  changes: read<void, Changes>(),
  settings: read<void, Settings>(),
  feed: read<{limit?: number} | void, FeedEntry[]>(),
  schedules: read<void, (Routine & {next: string})[]>(),
  approvals: read<void, Card[]>(),
});

/** The key of each object a user has one of: Profile, Lobby, Board and World. */
export const ME = "me";
