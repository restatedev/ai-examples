// The task board: one per user, next to the lobby. A task starts in the
// backlog, unclaimed; every persona hears about it, and the one whose skills
// fit claims it. The assignee moves it to done, follows its conversation and
// answers there. The reporter hears as it moves.
import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

export const taskStatus = z.enum(["backlog", "doing", "done"]);
export type TaskStatus = z.infer<typeof taskStatus>;

export type Task = {
  id: string;
  title: string;
  description: string;
  /** "user", or the persona that opened it: who hears as it moves. */
  reporter: string;
  /** The persona working on it; none while it waits in the backlog. */
  assignee?: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  /** How many comments it has. */
  comments: number;
};

export type TaskComment = {
  /** Its position in the task's conversation: 0, 1, 2, ... */
  n: number;
  at: number;
  /** "user", or a persona ID. */
  from: string;
  text: string;
  /** A line about the task itself (claimed, moved): not a message to anyone. */
  kind?: "event";
};

/** A chain of personas commenting on each other's tasks stops here. */
export const TASK_HOPS = 2;

const who = z.string().min(1).max(40);

export const boardContract = restate.iface.object("Board", {
  create: restate.iface.schemas({
    input: z.object({
      title: z.string().trim().min(1).max(120),
      description: z.string().trim().max(4000).default(""),
      reporter: who,
    }),
    output: z.string(),
    description: "Open a task in the backlog, and tell every persona. Returns its ID.",
  }),
  claim: restate.iface.json<{id: string; personaId: string}, {claimed: boolean; assignee?: string}>({
    description: "Take an unclaimed task: exactly one claim succeeds.",
  }),
  assign: restate.iface.json<{id: string; to: string; by: string}, void>({
    description: "Hand a task to a persona. By the user, or by its assignee.",
  }),
  move: restate.iface.schemas({
    input: z.object({id: z.string(), status: taskStatus, by: who}),
    output: z.void(),
    description: "Move a task to another column. By the user, or by its assignee.",
  }),
  comment: restate.iface.schemas({
    input: z.object({
      id: z.string(),
      from: who,
      text: z.string().trim().min(1).max(8000),
      hops: z.number().int().min(0).default(0),
    }),
    output: z.number(),
    description: "Add to a task's conversation. Wakes its assignee, unless it's theirs.",
  }),
  list: restate.iface.shared.json<void, {revision: number; tasks: Task[]}>(),
  read: restate.iface.shared.json<{id: string}, {task: Task; comments: TaskComment[]} | null>(),
});
