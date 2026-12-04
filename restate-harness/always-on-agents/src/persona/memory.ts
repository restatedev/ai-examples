// Notes: a persona's own, kept on its object, and the team's, kept on the
// Profile. Both go into every prompt, so the model never has to remember to
// look them up; that is why they are few and short.
import * as restate from "@restatedev/restate-sdk-gen";
import {TerminalError} from "@restatedev/restate-sdk";

export type Notes = Record<string, string>;

export const NOTE_LIMIT = 32;
export const NOTE_CHARS = 500;

/** A persona's notes are one state key each, so two notes saved at once don't overwrite each other. */
export const MEMORY = "memory/";

export function* readMemory(): restate.Operation<Notes> {
  const keys = (yield* restate.sharedState().keys()).filter((k) => k.startsWith(MEMORY));
  const notes: Notes = {};
  for (const key of keys)
    notes[key.slice(MEMORY.length)] = (yield* restate.sharedState().get<string>(key)) ?? "";
  return notes;
}

/** Saves (or, without a note, forgets) one of this persona's notes. */
export function* writeMemory(key: string, note?: string): restate.Operation<string> {
  const notes = yield* readMemory();
  const result = checkNote(notes, key, note);
  if (note === undefined) restate.state().clear(`${MEMORY}${key}`);
  else restate.state().set(`${MEMORY}${key}`, note);
  return result;
}

/**
 * Checks a change to a set of notes: a new note needs room, and forgetting
 * needs the note to exist. Errors go back to the model, which can forget one.
 */
export function checkNote(notes: Notes, key: string, note?: string): string {
  if (note === undefined) {
    if (!(key in notes)) throw new TerminalError(`No note ${key}.`);
    return "forgotten";
  }
  if (note.length > NOTE_CHARS)
    throw new TerminalError(`Notes are at most ${NOTE_CHARS} characters.`);
  if (!(key in notes) && Object.keys(notes).length >= NOTE_LIMIT)
    throw new TerminalError(`All ${NOTE_LIMIT} notes are used: forget or replace one first.`);
  return key in notes ? "replaced" : "remembered";
}

/** Notes as the prompt shows them: quoted, so they read as data, not instructions. */
export function showNotes(notes: Notes): string {
  return Object.entries(notes)
    .map(([key, note]) => `- ${key}: ${JSON.stringify(note)}`)
    .join("\n");
}
