// The lobby: one room per user where the user and every persona talk in the
// open, IRC style. `@id` wakes only that persona. A message from the user that
// mentions no one, or says @all, goes to everyone, as in a standup: each
// persona answers or passes. Answers come back to the room, and their mentions
// wake the next personas, up to LOBBY_HOPS. The lobby never waits on a
// persona: it appends and sends.
import * as restate from "@restatedev/restate-sdk-gen";
import {SendOpts} from "@restatedev/restate-sdk";
import {lobbyContract, LOBBY_HOPS, type LobbyMessage} from "./contracts/lobby.js";
import {personaContract} from "./contracts/persona.js";
import {profileContract} from "./contracts/profile.js";

/** The room keeps this many messages; the count keeps going. */
const KEEP = 500;

type State = {messages: LobbyMessage[]; count: number; members: string[]};

/** Appends a message, returning its position. */
function* append(message: Omit<LobbyMessage, "n" | "at">): restate.Operation<number> {
  const userId = restate.handlerRequest().key!;
  const count = (yield* get("count")) ?? 0;
  const at = yield* restate.date().now();
  const messages = [...((yield* get("messages")) ?? []), {...message, n: count, at}].slice(-KEEP);
  restate.state().set("messages", messages);
  restate.state().set("count", count + 1);
  // Tell the Profile, so the UI knows to fetch the new messages.
  restate.sendClient(profileContract, userId).lobbyChanged({messages: count + 1});
  return count;
}

/**
 * How each persona says hello when it joins: written, not generated, so joining
 * costs nothing. Chief, the first to join, walks the user through the app and
 * the team; the built-ins say what they can do, with examples.
 */
function greeting(persona: {id: string; name: string; role: string}, user: string): string {
  const hi = user ? `Hi ${user}!` : "Hi!";
  switch (persona.id) {
    case "chief":
      return [
        `👋 ${hi} I'm Chief, your chief of staff. I run your day and build your team: tell me what you need, and I'll take it on, or bring in a persona that's good at it.`,
        "",
        "Two teammates are here from the start:",
        "- **@support** sets up this app for you: connects your apps, decides who may use what, and changes any setting.",
        "- **@scheduler** takes anything recurring or for later: a daily brief, a weekly check, a reminder.",
        "",
        "How to work with us:",
        "- **Here in the lobby**, write to everyone, or @mention one of us.",
        "- **On the Board**, add a task: the persona it fits claims it and keeps you posted.",
        "- **In Approvals**, anything that others would see, like an email or a post, waits for your OK.",
        "- **Tap a circle** above to chat with one of us directly.",
        "",
        "To start: where are you based, and what's on your plate this week?",
      ].join("\n");
    case "support":
      return [
        `👋 ${hi} I'm Support, the team's tech support.`,
        "- You can ask me to change any configuration of this app for you: connect an app, or decide which persona may use what.",
        "- I can set up triggers: an event from an app, like a Slack message or a new GitHub issue, wakes the persona it's for.",
        "- I can stop asking you before a tool you trust, or start asking again.",
      ].join("\n");
    case "scheduler":
      return [
        `👋 ${hi} I'm Scheduler. Anything recurring or for later goes through me, for example:`,
        "- \"Every weekday at 8, a brief of my day.\"",
        "- \"Remind me Friday to send the invoices.\"",
        "- \"Check flight prices to Lisbon every 6 hours.\"",
        "Tell me what, who does it and when. I'll ask you before anything starts running on its own.",
      ].join("\n");
    default: {
      const intro = persona.role.split(/(?<=\.)\s/)[0] ?? "";
      return `👋 ${hi} I'm ${persona.name}, just joined the team. ${intro}`.trim();
    }
  }
}

/** Joins the persona if it isn't a member yet: a hello, which wakes no one. */
function* join(persona: {id: string; name: string; role: string}, user: string): restate.Operation<boolean> {
  const members = (yield* get("members")) ?? [];
  if (members.includes(persona.id)) return false;
  restate.state().set("members", [...members, persona.id]);
  yield* append({from: persona.id, text: greeting(persona, user), woke: [], kind: "join"});
  return true;
}
const get = <K extends keyof State>(key: K) => restate.sharedState().get<State[K]>(key);

export const lobby = restate.implement(lobbyContract, {
  handlers: {
    *post({from, text, hops}) {
      const userId = restate.handlerRequest().key!;
      const {personas} = yield* restate.client(profileContract, userId).snapshot();
      const ids = new Set(personas.map((p) => p.id));
      const mentioned = [...text.matchAll(/@([a-z][a-z0-9-]*)/gi)]
        .map((m) => m[1]!.toLowerCase())
        .filter((id) => ids.has(id) && id !== from);
      // Only the user reaches everyone: a persona's "thanks @all" mustn't wake the team.
      const outsider = from === "user";
      const all = outsider && (mentioned.length === 0 || /@(all|everyone)\b/i.test(text));
      let woke = [...new Set(all ? personas.map((p) => p.id).filter((id) => id !== from) : mentioned)];
      // Personas mentioning personas: only so far, so they can't keep a loop going.
      if (!outsider && hops >= LOBBY_HOPS) woke = [];

      const count = yield* append({from, text, woke});

      for (const id of woke) {
        const work = {
          id: `lobby-${count}-${id}`,
          kind: "lobby" as const,
          from,
          text,
          hops: outsider ? 0 : hops + 1,
          ...(all ? {toAll: true} : {}),
        };
        // A busy persona hears a message to everyone now, as steering, and may
        // answer with `say`; its queued copy is then skipped. An idle one runs
        // the queued copy.
        if (all)
          restate
            .sendClient(personaContract, id)
            .overhear({n: count, from, text}, SendOpts.from({idempotencyKey: `overhear-${userId}-${count}-${id}`}));
        restate
          .sendClient(personaContract, id)
          .deliver(work, SendOpts.from({idempotencyKey: `lobby-${userId}-${count}-${id}`}));
      }
      return count;
    },
    *report({from, text, failed}) {
      return yield* append({from, text, woke: [], kind: "report", ...(failed ? {failed} : {})});
    },
    *join({personaId}) {
      const userId = restate.handlerRequest().key!;
      const {personas, facts} = yield* restate.client(profileContract, userId).snapshot();
      const persona = personas.find((p) => p.id === personaId);
      return persona ? yield* join(persona, facts.name) : false;
    },
    *welcome() {
      const userId = restate.handlerRequest().key!;
      const {personas, facts} = yield* restate.client(profileContract, userId).snapshot();
      const joined: string[] = [];
      // The primary first, then the built-ins and the rest, as the team lists them.
      for (const p of [...personas].sort((a, b) => Number(b.primary) - Number(a.primary)))
        if (yield* join(p, facts.name)) joined.push(p.id);
      return joined;
    },
    *read(input) {
      const messages = (yield* get("messages")) ?? [];
      const count = (yield* get("count")) ?? 0;
      const first = count - messages.length;
      const from = Math.max(first, input?.from ?? Math.max(first, count - (input?.limit ?? 50)));
      const to = Math.min(count, from + (input?.limit ?? 200));
      return {messages: messages.slice(from - first, to - first), next: to};
    },
  },
  options: {handlers: {read: {shared: true}}},
});
