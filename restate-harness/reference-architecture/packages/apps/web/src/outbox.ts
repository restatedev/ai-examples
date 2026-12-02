// Messages the user sent that the history doesn't show yet.
//
// Restate Harness saves a turn's input with the turn's first save, after the first
// model call returns, and a queued message only once its own turn starts.
// Until then, the transcript shows the message from this outbox, so it
// appears as soon as the user sends it. A message leaves the outbox once the
// history has a user or steering message with the same text, at or after the
// index the history had reached when the message was sent.

import {useCallback, useMemo, useState} from "react";

import {randomUUID} from "./random-uuid";
import type {TranscriptRow} from "./transcript-entries";

export type Outgoing = {
  id: string;
  /** How the message was sent. A steer without a running turn starts one. */
  mode: "ask" | "steer";
  text: string;
  /** The index the next history message would get when this one was sent. */
  after: number;
  /** `sending` until the agent answers, `queued` while it waits for a turn. */
  state: "sending" | "queued" | "accepted";
};

/**
 * The outgoing messages the rows don't show yet, in the order they were sent.
 * Each row confirms at most one message, so sending the same text twice needs
 * two rows. The history only grows, so a confirmed message stays confirmed.
 */
export function unconfirmed(
  rows: TranscriptRow[],
  outbox: Outgoing[],
): Outgoing[] {
  const inputs = rows.filter(isInput);
  const used = new Set<number>();
  return outbox.filter((outgoing) => {
    const shown = inputs.find(
      (row) =>
        row.index >= outgoing.after &&
        row.text === outgoing.text &&
        !used.has(row.index),
    );
    if (!shown) return true;
    used.add(shown.index);
    return false;
  });
}

type InputRow = Extract<TranscriptRow, {kind: "user" | "steer"}>;

function isInput(row: TranscriptRow): row is InputRow {
  return row.kind === "user" || row.kind === "steer";
}

export type Outbox = {
  /** Shows a message the user is sending; returns its ID. */
  add(mode: Outgoing["mode"], text: string): string;
  update(id: string, change: Partial<Pick<Outgoing, "mode" | "state">>): void;
  /** Removes a message the agent didn't accept. */
  remove(id: string): void;
};

/** The messages to show after the history rows, and the outbox to send with. */
export function useOutbox(rows: TranscriptRow[], nextIndex: number) {
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const pending = useMemo(() => unconfirmed(rows, outgoing), [rows, outgoing]);

  const add = useCallback(
    (mode: Outgoing["mode"], text: string) => {
      const id = randomUUID();
      setOutgoing((current) => [
        ...current,
        {id, mode, text, after: nextIndex, state: "sending"},
      ]);
      return id;
    },
    [nextIndex],
  );
  const update = useCallback<Outbox["update"]>((id, change) => {
    setOutgoing((current) =>
      current.map((item) => (item.id === id ? {...item, ...change} : item)),
    );
  }, []);
  const remove = useCallback((id: string) => {
    setOutgoing((current) => current.filter((item) => item.id !== id));
  }, []);

  const outbox = useMemo<Outbox>(
    () => ({add, update, remove}),
    [add, update, remove],
  );
  return {pending, outbox};
}
