import assert from "node:assert/strict";
import {test} from "node:test";

import {unconfirmed} from "../src/outbox.ts";

const user = (index, text) => ({kind: "user", index, text});
const steer = (index, text) => ({kind: "steer", index, text});
const outgoing = (id, text, after, extra = {}) => ({
  id,
  mode: "ask",
  text,
  after,
  state: "accepted",
  ...extra,
});

test("a sent message shows until the history saves it", () => {
  const sent = [outgoing("a", "Weather in Berlin?", 4)];
  assert.deepEqual(unconfirmed([user(0, "Hi")], sent), sent);
  assert.deepEqual(
    unconfirmed([user(0, "Hi"), user(4, "Weather in Berlin?")], sent),
    [],
  );
});

test("an identical message from before the send doesn't confirm it", () => {
  const sent = [outgoing("a", "Again", 3)];
  assert.deepEqual(unconfirmed([user(1, "Again")], sent), sent);
});

test("sending the same text twice needs two saved messages", () => {
  const sent = [outgoing("a", "Next", 2), outgoing("b", "Next", 2)];
  assert.deepEqual(
    unconfirmed([user(2, "Next")], sent).map(({id}) => id),
    ["b"],
  );
  assert.deepEqual(unconfirmed([user(2, "Next"), user(9, "Next")], sent), []);
});

test("a steer is confirmed by a steering note or, without a turn, by a user message", () => {
  const sent = [outgoing("a", "Use Fahrenheit", 5, {mode: "steer"})];
  assert.deepEqual(unconfirmed([steer(7, "Use Fahrenheit")], sent), []);
  assert.deepEqual(unconfirmed([user(5, "Use Fahrenheit")], sent), []);
});

test("other rows don't confirm a message", () => {
  const sent = [outgoing("a", "Done?", 0)];
  const rows = [
    {kind: "answer", index: 1, text: "Done?"},
    {kind: "turn-end", turnId: "t1", status: "failed"},
  ];
  assert.deepEqual(unconfirmed(rows, sent), sent);
});
