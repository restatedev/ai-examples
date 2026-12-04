// The lobby's contract: one room per user, where the user and every persona
// talk in the open.
import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

export type LobbyMessage = {
  /** Its position in the room: 0, 1, 2, ... */
  n: number;
  at: number;
  /** "user", or a persona ID. */
  from: string;
  text: string;
  /** The personas it woke. */
  woke: string[];
  /** A persona joining the room, or reporting finished background work: a line, not a message to anyone. */
  kind?: "join" | "report";
  /** A report of work that didn't finish. */
  failed?: boolean;
};

/** A chain of persona-to-persona mentions stops here. */
export const LOBBY_HOPS = 2;

export const lobbyContract = restate.iface.object("Lobby", {
  post: restate.iface.schemas({
    input: z.object({
      from: z.string().min(1),
      text: z.string().trim().min(1).max(8000),
      hops: z.number().int().min(0).default(0),
    }),
    output: z.number(),
    description: "Post to the room. Returns the message's position.",
  }),
  join: restate.iface.json<{personaId: string}, boolean>({description: "Announce a persona. Internal."}),
  report: restate.iface.json<{from: string; text: string; failed?: boolean}, number>({
    description: "A line about finished background work. Wakes no one. Internal.",
  }),
  welcome: restate.iface.json<void, string[]>({description: "Announce every persona not yet in the room."}),
  read: restate.iface.shared.json<
    {from?: number; limit?: number} | void,
    {messages: LobbyMessage[]; next: number}
  >(),
});
