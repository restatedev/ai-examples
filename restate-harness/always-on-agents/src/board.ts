// The task board: one per user. A new task waits in the backlog and every
// persona hears about it; the one whose skills fit claims it, and claims are
// handled one at a time, so exactly one wins. Its assignee moves it on and
// answers its conversation; the reporter hears as it moves.
//
// The board never waits on a persona, only sends: a persona's turn calls the
// board (to claim, comment or move), so a call back would deadlock.
import * as restate from "@restatedev/restate-sdk-gen";
import {SendOpts, TerminalError} from "@restatedev/restate-sdk";
import {boardContract, TASK_HOPS, type Task, type TaskComment, type TaskStatus} from "./contracts/board.js";
import {personaContract, type Work} from "./contracts/persona.js";
import {profileContract} from "./contracts/profile.js";

/** A task's conversation keeps this many comments; the count keeps going. */
const KEEP = 200;

type State = {tasks: Record<string, Task>; revision: number; next: number};
const get = <K extends keyof State>(key: K) => restate.sharedState().get<State[K]>(key);
const commentsKey = (id: string) => `comments/${id}`;

function* task(id: string): restate.Operation<Task> {
  const found = (yield* get("tasks"))?.[id];
  if (!found) throw new TerminalError(`No task ${id}.`, {errorCode: 404});
  return found;
}

/** Saves the task, and tells the Profile the board moved, so pages refresh. */
function* save(t: Task) {
  const tasks = (yield* get("tasks")) ?? {};
  const revision = ((yield* get("revision")) ?? 0) + 1;
  restate.state().set("tasks", {...tasks, [t.id]: t});
  restate.state().set("revision", revision);
  restate.sendClient(profileContract, restate.handlerRequest().key!).boardChanged({revision});
}

/** Adds to a task's conversation; returns the comment's position. */
function* append(t: Task, comment: Omit<TaskComment, "n" | "at">): restate.Operation<{task: Task; n: number}> {
  const at = yield* restate.date().now();
  const comments = (yield* restate.sharedState().get<TaskComment[]>(commentsKey(t.id))) ?? [];
  const n = t.comments;
  restate.state().set(commentsKey(t.id), [...comments, {...comment, n, at}].slice(-KEEP));
  const updated = {...t, comments: n + 1, updatedAt: at};
  yield* save(updated);
  return {task: updated, n};
}

/** Gives a persona work on a task: it answers on the task. */
function wake(personaId: string, work: Omit<Work, "kind">) {
  const userId = restate.handlerRequest().key!;
  restate
    .sendClient(personaContract, personaId)
    .deliver({...work, kind: "task"}, SendOpts.from({idempotencyKey: `${userId}-${work.id}`}));
}

/**
 * Tells the reporter how the task moved: the user through the feed, a persona
 * once it's done. Not when they did it themselves.
 */
function* notifyReporter(t: Task, by: string, text: string, ref: string) {
  if (t.reporter === by) return;
  if (t.reporter === "user") {
    restate
      .sendClient(profileContract, restate.handlerRequest().key!)
      .publish({personaId: by === "user" ? undefined : by, kind: t.status === "done" ? "done" : "update", text: `${t.title}: ${text}`});
  } else if (t.status === "done") {
    // At the end of the chain: the reporter's answer comments, but wakes no one.
    wake(t.reporter, {id: `task-${t.id}-${ref}-${t.reporter}`, taskId: t.id, from: by, text, hops: TASK_HOPS});
  }
}

/** Only the user and the task's assignee may move it or hand it on. */
function checkMayChange(t: Task, by: string) {
  if (by !== "user" && by !== t.assignee)
    throw new TerminalError(`Only the user or ${t.assignee ?? "its assignee"} can change task ${t.id}.`, {errorCode: 403});
}

export const board = restate.implement(boardContract, {
  handlers: {
    *create({title, description, reporter}) {
      const n = ((yield* get("next")) ?? 0) + 1;
      restate.state().set("next", n);
      const now = yield* restate.date().now();
      const t: Task = {id: `t${n}`, title, description, reporter, status: "backlog", createdAt: now, updatedAt: now, comments: 0};
      yield* save(t);
      yield* append(t, {from: reporter, text: `Opened: ${title}`, kind: "event"});

      // Everyone but the reporter hears about it, and each claims it or passes.
      const userId = restate.handlerRequest().key!;
      const {personas} = yield* restate.client(profileContract, userId).snapshot();
      for (const p of personas)
        if (p.id !== reporter)
          wake(p.id, {
            id: `task-${t.id}-new-${p.id}`,
            taskId: t.id,
            toAll: true,
            from: reporter,
            text: `New task in the backlog, unclaimed: ${title}${description ? `\n${description}` : ""}`,
          });
      return t.id;
    },

    *claim({id, personaId}) {
      const t = yield* task(id);
      if (t.assignee) return {claimed: false, assignee: t.assignee};
      const claimed: Task = {...t, assignee: personaId, status: "doing"};
      yield* append(claimed, {from: personaId, text: `Claimed it`, kind: "event"});
      yield* notifyReporter(claimed, personaId, `${personaId} took it.`, "claimed");
      // Deciding to claim was its own turn: the work gets one of its own.
      wake(personaId, {
        id: `task-${id}-claimed-${personaId}`,
        taskId: id,
        from: t.reporter,
        text: `You claimed this task: work on it now. ${t.title}${t.description ? `\n${t.description}` : ""}`,
      });
      return {claimed: true, assignee: personaId};
    },

    *assign({id, to, by}) {
      const t = yield* task(id);
      checkMayChange(t, by);
      if (t.assignee === to) return;
      const status: TaskStatus = t.status === "backlog" ? "doing" : t.status;
      const {n} = yield* append({...t, assignee: to, status}, {from: by, text: `Handed to ${to}`, kind: "event"});
      wake(to, {id: `task-${id}-${n}-${to}`, taskId: id, from: by, text: `${by} handed this task to you.`});
    },

    *move({id, status, by}) {
      const t = yield* task(id);
      checkMayChange(t, by);
      if (t.status === status) return;
      const {task: moved, n} = yield* append({...t, status}, {from: by, text: `Moved to ${status}`, kind: "event"});
      yield* notifyReporter(moved, by, `moved to ${status}.`, `${n}`);
    },

    *comment({id, from, text, hops}) {
      const t = yield* task(id);
      const {task: updated, n} = yield* append(t, {from, text});
      // The assignee answers, unless it's its own comment, or a chain of
      // personas has gone on long enough.
      if (updated.assignee && updated.assignee !== from && (from === "user" || hops < TASK_HOPS))
        wake(updated.assignee, {
          id: `task-${id}-${n}-${updated.assignee}`,
          taskId: id,
          from,
          text,
          hops: from === "user" ? 0 : hops + 1,
        });
      if (from === updated.assignee) yield* notifyReporter(updated, from, text, `${n}`);
      return n;
    },

    *list() {
      const tasks = Object.values((yield* get("tasks")) ?? {}).sort((a, b) => b.updatedAt - a.updatedAt);
      return {revision: (yield* get("revision")) ?? 0, tasks};
    },

    *read({id}) {
      const t = (yield* get("tasks"))?.[id];
      if (!t) return null;
      const comments = (yield* restate.sharedState().get<TaskComment[]>(commentsKey(id))) ?? [];
      return {task: t, comments};
    },
  },
  options: {
    // The conversations can grow: only the task list and counters load up front.
    state: {preload: ["tasks", "revision", "next"]},
    handlers: {list: {shared: true}, read: {shared: true}},
  },
});
