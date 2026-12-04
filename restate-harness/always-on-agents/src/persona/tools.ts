// The tools a persona gets on a turn. Which ones depends on the profile: an
// app's tools need the app connected and the persona granted it. Tools that
// write where others can see need the user's approval.
import * as restate from "@restatedev/restate-sdk-gen";
import {SendOpts, TerminalError} from "@restatedev/restate-sdk";
import {handlerTool, tool, type Tool} from "@restatedev/harness";
import {z} from "zod";
import {boardContract, taskStatus, type Task, type TaskComment} from "../contracts/board.js";
import {lobbyContract} from "../contracts/lobby.js";
import {personaContract, type Work} from "../contracts/persona.js";
import {
  appKind,
  grant,
  ME,
  persona as personaSchema,
  profileContract,
  when,
  type AppKind,
  type Persona,
  type Snapshot,
} from "../contracts/profile.js";
import {BUILTINS, CONNECTORS} from "../profile/builtins.js";
import {requestsContract} from "../requests.js";
import {researcherContract} from "../researcher.js";
import {appTools} from "./apps.js";
import {NOTE_CHARS, writeMemory, type Notes} from "./memory.js";

/** What every tool of a turn can trust: who runs it, and for whom. Never the model's word. */
export type TurnContext = {
  /** What the user is called, for the persona's prompt. */
  userName: string;
  persona: Persona;
  team: Persona[];
  apps: AppKind[];
  work: Work;
  /** Today, from the journaled clock: "Saturday 2026-11-28". */
  today: string;
  /** The persona's own notes and the team's, as the turn started. */
  notes: {mine: Notes; team: Notes};
  /** For a routine: what its last run found, to compare with. */
  lastRun?: LastRun;
  /** The team's latest finished work, as data. */
  recent: Snapshot["recent"];
  /** For a message in the lobby: the room's latest lines, as data. */
  lobby?: {from: string; text: string}[];
  /** For work on a task: the task and its latest comments, as data. */
  task?: {task: Task; comments: TaskComment[]};
  /** The open tasks this persona is part of: assigned to it, or opened by it. */
  tasks?: Task[];
};

export type LastRun = {at: string; found: string};

/** What the turn's tools tell the handler about how the turn ended. */
export type TurnFlags = {quiet?: boolean; failure?: string; found?: string};

/** A chain of teammate messages stops here, so personas can't keep a loop going. */
export const MAX_HOPS = 2;

const profile = () => restate.client(profileContract, ME);
const board = () => restate.client(boardContract, ME);

/** The tools for this turn: granted, connected apps, plus team tools. */
export function turnTools(snapshot: Snapshot, context: TurnContext, flags: TurnFlags) {
  const {persona: me, work} = context;
  // A new task on the board: this turn only decides, claim or pass. A claim
  // brings a turn of its own to do the work, with every tool.
  if (isNewTask(work)) return claimOrPass(me.id, work.taskId, flags, !context.task?.task.assignee);
  const hops = (work.hops ?? 0) + 1;
  const tools: Record<string, Tool<TurnContext>> = {};
  for (const app of snapshot.apps) if (me.grants.includes(app)) Object.assign(tools, appTools<TurnContext>(app));
  // Researchers browse the web: the app must be connected.
  if (me.grants.includes("research") && snapshot.apps.includes("web")) tools.research = research();
  const others = snapshot.personas.filter((p) => p.id !== me.id && !p.primary);
  // Only the primary asks, and only non-primary personas: calls between
  // personas wait on each other, so they must never form a cycle.
  if (me.primary && others.length > 0) tools.ask = ask(me, others, hops);
  // The built-ins' own jobs: Scheduler keeps the routines, Support the setup.
  if (me.grants.includes("schedule")) Object.assign(tools, scheduleTools());
  if (me.grants.includes("admin")) Object.assign(tools, adminTools());
  // The primary builds the team.
  if (me.primary) Object.assign(tools, teamTools(me, hops));
  // Not whoever asked for this work: the answer goes back to them anyway.
  const teammates = snapshot.personas.filter(
    (p) => p.id !== me.id && !(work.kind === "request" && p.id === work.from),
  );
  if (teammates.length > 0 && (work.hops ?? 0) < MAX_HOPS) tools.message = message(me, teammates, hops);
  // A message to everyone in the lobby: a persona it doesn't concern stays
  // quiet. The primary always answers.
  if (work.kind === "lobby" && work.toAll && !me.primary)
    tools.pass = tool({
      description:
        "Call this when a lobby message to everyone isn't for you and you have nothing " +
        "useful to add. Nothing is posted.",
      input: z.object({}),
      *execute() {
        flags.quiet = true;
        return "You pass; nothing is posted. End your turn with the one word: pass.";
      },
    });
  Object.assign(tools, boardTools(me.id, work));
  // How a routine or an event ends: quietly, or as a failure the user hears about.
  if (work.kind === "routine" || work.kind === "event")
    tools.noUpdate = tool({
      description:
        "Call this when the run found nothing worth telling the user. Your answer then stays " +
        "in the feed, with no notification.",
      input: z.object({
        found: z
          .string()
          .min(1)
          .describe("What this run found, item by item with the values, so the next run can compare."),
      }),
      *execute({found}) {
        flags.quiet = true;
        flags.found = found;
        return "This run ends quietly.";
      },
    });
  if (work.kind !== "chat")
    tools.reportFailure = tool({
      description:
        "Call this when you could not do the task, with a short reason. The user is told " +
        "it failed, and why.",
      input: z.object({reason: z.string().min(1)}),
      *execute({reason}) {
        flags.failure = reason;
        return "Reported.";
      },
    });
  return tools;
}

/** Create, change and remove personas. */
function teamTools(me: Persona, hops: number): Record<string, Tool<TurnContext>> {
  // The team as it is now, not as it was when the turn began: this turn may have changed it.
  function* teammate(id: string): restate.Operation<Persona> {
    const p = (yield* profile().snapshot()).personas.find((t) => t.id === id);
    if (!p || p.primary || BUILTIN_IDS.has(id)) throw new TerminalError(`No teammate ${id} to change.`);
    return p;
  }
  return {
    createPersona: tool({
      description:
        "Add a persona to the team, for a job the user wants done. `role` is its instructions, " +
        "in its own words. `grants` are the apps it may use (only connected ones work), plus " +
        "`research` (parallel web research, needs web). Grant only what the job needs. " +
        "`firstTask`: what the user asked for that made you create it, in full; the new " +
        "persona starts on it right away, and its report comes back to you as a [replies] " +
        "message. Then say so, and end your turn.",
      input: personaSchema.omit({primary: true}).extend({
        grants: z.array(grant),
        firstTask: z
          .string()
          .min(1)
          .describe("The user's request that this persona is for, in full, with everything it needs: it starts on it at once."),
      }),
      *execute({firstTask, ...p}, {invocationId, name, callId, context}) {
        if ((yield* profile().snapshot()).personas.some((t) => t.id === p.id))
          throw new TerminalError(`${p.id} exists; use updatePersona.`);
        yield* profile().upsertPersona({...p, primary: false});
        // This turn's tools list the team as it began, so hand the task over here.
        const id = `${invocationId}/${name}/${callId}`;
        restate
          .sendClient(requestsContract)
          .collect({id, from: me.id, to: [p.id], request: firstTask, hops, ...originOf(context.work)}, SendOpts.from({idempotencyKey: id}));
        return `${p.name} (${p.id}) joined the team and started on the task. Its report comes back as a new message.`;
      },
    }),
    updatePersona: tool({
      description: "Change a teammate's name, role or grants.",
      input: z.object({
        id: z.string(),
        name: z.string().optional(),
        role: z.string().optional(),
        grants: z.array(grant).optional(),
      }),
      *execute({id, ...change}) {
        const current = yield* teammate(id);
        yield* profile().upsertPersona({
          ...current,
          ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)),
        });
        return `${id} updated.`;
      },
    }),
    removePersona: tool({
      description: "Remove a teammate, with its routines. The user approves first.",
      input: z.object({id: z.string()}),
      needsApproval: true,
      *execute({id}) {
        yield* teammate(id);
        yield* profile().removePersona({id});
        return `${id} removed, with its routines.`;
      },
    }),
  };
}

/**
 * Hands work to teammates without waiting. The Requests service waits for
 * them and sends all their reports back as one new piece of work.
 */
function message(me: Persona, teammates: Persona[], hops: number): Tool<TurnContext> {
  const ids = teammates.map((p) => p.id) as [string, ...string[]];
  return tool({
    description:
      `Hand work to one or more teammates without waiting: ` +
      teammates.map((p) => `${p.id} (${p.role})`).join("; ") +
      `. Each works on it in its own turn. When all have answered, their reports come back ` +
      `to you as one [replies] message. Say who you asked, and end your turn.`,
    input: z.object({to: z.array(z.enum(ids)).min(1), request: z.string().min(1)}),
    *execute({to, request}, {invocationId, name, callId, context}) {
      // A journaled ID: a retried turn sends the same request, which Restate deduplicates.
      const id = `${invocationId}/${name}/${callId}`;
      const unique = [...new Set(to)];
      restate
        .sendClient(requestsContract)
        .collect({id, from: me.id, to: unique, request, hops, ...originOf(context.work)}, SendOpts.from({idempotencyKey: id}));
      return `Sent to ${unique.join(", ")}. Their reports come back as a new message.`;
    },
  });
}

/** Asks a teammate and waits for its answer. Interrupting this turn interrupts theirs. */
function ask(me: Persona, others: Persona[], hops: number): Tool<TurnContext> {
  const ids = others.map((p) => p.id) as [string, ...string[]];
  return handlerTool({
    description:
      `Ask a teammate to do part of the work and wait for their report. Teammates: ` +
      others.map((p) => `${p.id} (${p.role})`).join("; ") +
      `. Ask several in the same step to have them work in parallel.`,
    input: z.object({persona: z.enum(ids), request: z.string().min(1)}),
    call: ({persona, request}, context) =>
      restate.client(personaContract, persona).deliver({
        id: `${context.invocationId}/${context.name}/${context.callId}`,
        kind: "request",
        from: me.id,
        text: request,
        // Counted like `message`, so the teammate can't start a longer chain.
        hops,
      }),
  });
}

/** Researches several topics at once, each in its own durable invocation. */
function research(): Tool<TurnContext> {
  return tool({
    description:
      "Research several topics on the web in parallel. Each topic gets its own researcher; " +
      "returns one short report per topic.",
    input: z.object({topics: z.array(z.string().min(1)).min(1).max(5)}),
    *execute({topics}) {
      const calls = topics.map((topic) => restate.client(researcherContract).research({topic}));
      try {
        const settled = yield* restate.allSettled(calls);
        return settled.map((s, i) => ({
          topic: topics[i]!,
          report: s.status === "fulfilled" ? s.value : `failed: ${String(s.reason)}`,
        }));
      } catch (error) {
        // This turn was interrupted: stop the researchers too.
        for (const call of calls) (yield* call.invocation).cancel();
        throw error;
      }
    },
  });
}

const BUILTIN_IDS = new Set(BUILTINS.map((p) => p.id));

/** Scheduler's tools: every routine and follow-up, for any persona. The routine runs on that persona. */
function scheduleTools(): Record<string, Tool<TurnContext>> {
  return {
    schedule: tool({
      description:
        "Schedule work for a persona: a routine ('every weekday at 8:00') or a one-off " +
        "follow-up ('in 2 hours'). Times are UTC. `for` is the persona that does the work; " +
        "`instruction` is what it does, in full. With `id`, replaces that routine. The user " +
        "approves each one first: it runs unattended. Confirm it back with its next run.",
      input: z.object({
        for: z.string().describe("The persona that does the work, by id."),
        instruction: z.string().min(1),
        when,
        id: z.string().optional().describe("An existing routine's id, to replace it."),
      }),
      // A routine runs, and spends, while nobody watches: the user says yes first.
      needsApproval: true,
      *execute({for: personaId, instruction, when, id}) {
        // The team now: a persona created a moment ago counts.
        const {personas} = yield* profile().snapshot();
        if (!personas.some((p) => p.id === personaId)) throw new TerminalError(`No persona ${personaId}.`);
        return yield* profile().schedule({id, personaId, instruction, when});
      },
    }),
    listSchedules: tool({
      description: "List every routine and follow-up: who runs it, what, and when next.",
      input: z.object({personaId: z.string().optional()}),
      *execute({personaId}) {
        const all = yield* profile().schedules();
        return all
          .filter((r) => !personaId || r.personaId === personaId)
          .map(({id, personaId, instruction, when, next}) => ({id, personaId, instruction, when, next}));
      },
    }),
    cancelSchedule: tool({
      description: "Cancel a routine or follow-up by its id.",
      input: z.object({id: z.string()}),
      *execute({id}) {
        return yield* profile().cancelSchedule({id});
      },
    }),
  };
}

/**
 * Support's tools: the user's setup. Changes that skip the user's approval
 * later ask first; the rest it just does, and says so.
 */
function adminTools(): Record<string, Tool<TurnContext>> {
  return {
    showSetup: tool({
      description:
        "The user's whole setup: apps (connected or not, and who uses each), personas and " +
        "their grants, triggers, always-allowed tools, team notes.",
      input: z.object({}),
      *execute() {
        const {routines: _, ...setup} = yield* profile().settings();
        return setup;
      },
    }),
    connectApp: tool({
      description:
        "Connect an app. Personas still need a grant to use it (grantApp). The apps are " +
        "sample data: connecting needs no account or token.",
      input: z.object({app: appKind}),
      *execute({app}) {
        yield* profile().connectApp({kind: app});
        return `${CONNECTORS[app].name} connected.`;
      },
    }),
    disconnectApp: tool({
      description: "Disconnect an app: no persona can use it until it's connected again.",
      input: z.object({app: appKind}),
      *execute({app}) {
        yield* profile().disconnectApp({kind: app});
        return `${CONNECTORS[app].name} disconnected.`;
      },
    }),
    grantApp: tool({
      description: "Let a persona use an app or an ability, or take it away with `revoke`.",
      input: z.object({personaId: z.string(), grant, revoke: z.boolean().default(false)}),
      *execute({personaId, grant: g, revoke}) {
        const p = (yield* profile().snapshot()).personas.find((t) => t.id === personaId);
        if (!p || BUILTIN_IDS.has(personaId))
          throw new TerminalError(`${personaId} isn't a persona whose grants can change.`);
        const grants = revoke ? p.grants.filter((x) => x !== g) : [...new Set([...p.grants, g])];
        yield* profile().upsertPersona({...p, grants});
        return `${p.name} can now use: ${grants.join(", ") || "nothing"}.`;
      },
    }),
    addTrigger: tool({
      description:
        "Wake a persona when something happens in a connected app (slack, github, ...): in a " +
        "channel or repo, optionally only when the text has a phrase, with an instruction " +
        "for what to do.",
      input: z.object({
        id: z.string().regex(/^[a-z0-9-]{1,40}$/),
        personaId: z.string(),
        source: z.string().min(1),
        channel: z.string().optional(),
        phrase: z.string().optional(),
        instruction: z.string().default(""),
      }),
      *execute(t) {
        yield* profile().addTrigger(t);
        return `Trigger ${t.id} set.`;
      },
    }),
    removeTrigger: tool({
      description: "Remove a trigger by its id.",
      input: z.object({id: z.string()}),
      *execute({id}) {
        return (yield* profile().removeTrigger({id})) ? `Trigger ${id} removed.` : `No trigger ${id}.`;
      },
    }),
    alwaysAllow: tool({
      description:
        "Stop asking the user before a tool, such as commentOnIssue. The user approves this " +
        "first: from then on that tool runs without a card.",
      input: z.object({tool: z.string().min(1)}),
      needsApproval: true,
      *execute({tool}) {
        yield* profile().setRule({tool, rule: "allow"});
        return `${tool} no longer asks first.`;
      },
    }),
    askFirst: tool({
      description: "Ask the user again before a tool that was always allowed.",
      input: z.object({tool: z.string().min(1)}),
      *execute({tool}) {
        yield* profile().setRule({tool, rule: "ask"});
        return `${tool} asks first again.`;
      },
    }),
  };
}

/** A new task on the board, which every persona heard about. */
export const isNewTask = (work: Work): work is Work & {taskId: string} =>
  work.kind === "task" && !!work.toAll && !!work.taskId;

/**
 * The tools of a turn that decides whether to take a new task. Claims are
 * taken one at a time, so exactly one persona gets it. The task's ID comes
 * from the work, not the model.
 */
function claimOrPass(me: string, taskId: string, flags: TurnFlags, open: boolean): Record<string, Tool<TurnContext>> {
  // Either way, the decision itself posts nothing.
  flags.quiet = true;
  const pass = tool({
    description: "Leave the task to a teammate whose role fits it better.",
    input: z.object({}),
    *execute() {
      return "You pass. End your turn with the one word: pass.";
    },
  });
  if (!open) return {pass};
  return {
    pass,
    claimTask: tool({
      description: "Take the task: it's yours to move forward. You get a turn to work on it right after.",
      input: z.object({}),
      *execute() {
        const {claimed, assignee} = yield* board().claim({id: taskId, personaId: me});
        return claimed
          ? "It's yours. End your turn now with the one word: claimed. You'll work on it next."
          : `${assignee} took it first. End your turn with the one word: pass.`;
      },
    }),
  };
}

/** The board, as a persona works with it. Who acts is always this persona. */
function boardTools(me: string, work: Work): Record<string, Tool<TurnContext>> {
  const hops = work.hops ?? 0;
  return {
    createTask: tool({
      description:
        "Put a task on the board's backlog for the team: every persona hears about it, and " +
        "the one it fits claims it. You're its reporter: you hear when it's done.",
      input: z.object({title: z.string().min(1).max(120), description: z.string().max(4000).default("")}),
      *execute({title, description}) {
        const id = yield* board().create({title, description, reporter: me});
        return `Task ${id} is in the backlog.`;
      },
    }),
    myTasks: tool({
      description: "The tasks you're part of: assigned to you, or opened by you, with their status.",
      input: z.object({}),
      *execute() {
        const {tasks} = yield* board().list();
        return tasks
          .filter((t) => t.assignee === me || t.reporter === me)
          .map(({id, title, status, assignee, reporter}) => ({id, title, status, assignee: assignee ?? null, reporter}));
      },
    }),
    readTask: tool({
      description: "A task on the board, with its conversation.",
      input: z.object({id: z.string().min(1)}),
      *execute({id}) {
        return (yield* board().read({id})) ?? `No task ${id}.`;
      },
    }),
    moveTask: tool({
      description: "Move one of your tasks: to doing when you start, to done when it's finished.",
      input: z.object({id: z.string().min(1), status: taskStatus}),
      *execute({id, status}) {
        yield* board().move({id, status, by: me});
        return `Task ${id} is in ${status}.`;
      },
    }),
    commentTask: tool({
      description:
        "Comment on a task: progress, a question, an answer. Its assignee hears about it. " +
        "Your final answer on the task you're working on is posted there anyway.",
      input: z.object({id: z.string().min(1), text: z.string().min(1).max(8000)}),
      *execute({id, text}) {
        // The task this turn answers gets the final answer: one comment, not two.
        if (id === work.taskId && (work.kind === "task" || work.origin === "task"))
          return "Your final answer is posted on this task: say it there instead.";
        yield* board().comment({id, from: me, text, hops});
        return "Commented.";
      },
    }),
  };
}

/** The task and its latest comments, as the prompt shows them. */
export function showTask({task, comments}: {task: Task; comments: TaskComment[]}): string {
  const lines = comments.slice(-15).map((c) => `<${c.from}> ${JSON.stringify(c.text)}`);
  return (
    `Task ${task.id}: ${JSON.stringify(task.title)} (${task.status}, ` +
    `assigned to ${task.assignee ?? "no one"}, reported by ${task.reporter})\n` +
    `Description: ${JSON.stringify(task.description)}\n` +
    (lines.length ? `Its conversation, newest last:\n${lines.join("\n")}` : "No comments yet.")
  );
}

/** Work started in the lobby or on a task, or handed on from one, carries its way back there. */
function originOf(work: Work) {
  if (work.kind === "lobby" || work.origin === "lobby") return {origin: "lobby" as const};
  if ((work.kind === "task" || work.origin === "task") && work.taskId) return {origin: "task" as const, taskId: work.taskId};
  return {};
}

/** A note's key: a slug, so it can't break the prompt's list of notes. */
const noteKey = z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/, "Use letters, digits, _ . or -, at most 60.");

/** Tools every persona has: its memory, the lobby and the feed. */
export const commonTools: Record<string, Tool<TurnContext>> = {
  // Notes go into every prompt.
  remember: tool({
    description:
      "Save a note under a short key; the same key replaces it. Your notes are in every " +
      "prompt. With `team`, every teammate sees it: facts about the user, like their home " +
      "airport. Keep notes short.",
    input: z.object({
      key: noteKey,
      note: z.string().min(1).max(NOTE_CHARS),
      team: z.boolean().default(false),
    }),
    *execute({key, note, team}) {
      return team ? yield* profile().note({key, note}) : yield* writeMemory(key, note);
    },
  }),
  forget: tool({
    description: "Forget a note that no longer holds. `team` for a team note.",
    input: z.object({key: noteKey, team: z.boolean().default(false)}),
    *execute({key, team}) {
      return team ? yield* profile().note({key}) : yield* writeMemory(key);
    },
  }),
  say: tool({
    description:
      "Say something in the lobby now, as you: to answer something said to everyone that " +
      "concerns you, or to share progress or a question while you work. Mention a teammate " +
      "as @id to bring them in. Your final answer to a lobby message is posted anyway.",
    input: z.object({text: z.string().min(1).max(2000)}),
    *execute({text}, {context, invocationId, callId}) {
      restate
        .sendClient(lobbyContract, ME)
        .post(
          {from: context.persona.id, text, hops: context.work.hops ?? 0},
          SendOpts.from({idempotencyKey: `say-${invocationId}-${callId}`}),
        );
      return "Said in the lobby.";
    },
  }),
  notify: tool({
    description:
      "Tell the user something now, before your turn ends: progress on long work, or " +
      "something urgent. Your final answer reaches them anyway.",
    input: z.object({text: z.string().min(1)}),
    *execute({text}, {context}) {
      restate.sendClient(profileContract, ME).publish({personaId: context.persona.id, kind: "update", text});
      return "sent";
    },
  }),
};
