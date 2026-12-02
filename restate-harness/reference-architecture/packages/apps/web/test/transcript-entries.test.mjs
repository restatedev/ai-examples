import assert from "node:assert/strict";
import {test} from "node:test";

import {transcriptRows} from "../src/transcript-entries.ts";

const note = (body) => JSON.stringify({source: "agent-runtime", ...body});
const indexed = (messages) =>
  messages.map((message, index) => ({index, message}));
const turn = (turnId, from, status, extra = {}) => ({
  turnId,
  from,
  status,
  source: {kind: "user"},
  startedAt: 1,
  ...extra,
});

test("a tool step shows each call with the result saved after it", () => {
  const rows = transcriptRows(
    indexed([
      {role: "user", content: "weather?"},
      {
        role: "assistant",
        content: "Checking.",
        calls: [{id: "c1", name: "getWeather", input: {city: "Berlin"}}],
      },
      {
        role: "tool",
        callId: "c1",
        name: "getWeather",
        result: {status: "success", output: "sunny"},
      },
      {role: "assistant", content: "It is sunny."},
    ]),
    [turn("t1", 0, "completed")],
  );
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["user", "step", "answer"],
  );
  assert.equal(rows[1].calls[0].status, "succeeded");
  assert.equal(rows[1].calls[0].output, "sunny");
});

test("a call still waiting for its result is running", () => {
  const rows = transcriptRows(
    indexed([
      {role: "user", content: "go"},
      {
        role: "assistant",
        content: "",
        calls: [{id: "c1", name: "slow", input: {}}],
      },
    ]),
    [turn("t1", 0, "running")],
  );
  assert.equal(rows[1].calls[0].status, "running");
});

test("a background call takes its later result; steering shows as its own row", () => {
  const rows = transcriptRows(
    indexed([
      {role: "user", content: "start a timer"},
      {
        role: "assistant",
        content: "",
        calls: [{id: "c1", name: "sleep", input: {milliseconds: 1000}}],
      },
      {
        role: "tool",
        callId: "c1",
        name: "sleep",
        result: {status: "pending", operationId: "c1"},
      },
      {role: "user", content: note({type: "steering", message: "also say hi"})},
      {
        role: "user",
        content: note({
          type: "background-tool-result",
          operationId: "c1",
          name: "sleep",
          result: {status: "cancelled", message: "interrupted"},
        }),
      },
      {role: "assistant", content: "Stopped."},
    ]),
    [turn("t1", 0, "interrupted", {reason: "User stopped it"})],
  );
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["user", "step", "steer", "answer", "turn-end"],
  );
  assert.equal(rows[1].calls[0].status, "cancelled");
  assert.equal(rows[2].text, "also say hi");
  assert.equal(rows[3].status, "interrupted");
  assert.equal(rows[4].reason, "User stopped it");
});

test("a turn from a schedule names its source, and a failure note is not a row", () => {
  const rows = transcriptRows(
    indexed([
      {role: "user", content: "daily report"},
      {role: "user", content: note({type: "run-failed", message: "boom"})},
    ]),
    [
      turn("t1", 0, "failed", {
        source: {kind: "schedule", id: "daily"},
        reason: "boom",
      }),
    ],
  );
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["user", "turn-end"],
  );
  assert.deepEqual(rows[0].source, {kind: "schedule", id: "daily"});
  assert.equal(rows[1].status, "failed");
});

test("a reply cut off at the output token limit is marked, and its calls failed", () => {
  const reason = "The model's reply was cut off at the output token limit.";
  const rows = transcriptRows(
    indexed([
      {role: "user", content: "write a lot"},
      {
        role: "assistant",
        content: "Part of a reply",
        calls: [{id: "c1", name: "writeFile", input: {path: "a.txt"}}],
        cutOff: true,
      },
      {
        role: "tool",
        callId: "c1",
        name: "writeFile",
        result: {
          status: "error",
          code: "cut_off",
          message: "Not run: the reply was cut off at the output token limit",
        },
      },
      {role: "user", content: note({type: "run-failed", message: reason})},
    ]),
    [turn("t1", 0, "failed", {reason})],
  );
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["user", "step", "turn-end"],
  );
  assert.equal(rows[1].cutOff, true);
  assert.equal(rows[1].calls[0].status, "failed");
  assert.equal(rows[2].reason, reason);
});
