import assert from "node:assert/strict";
import {test} from "node:test";

import {describeActivity, runningCalls} from "../src/turn-state.ts";

const note = (body) => JSON.stringify({source: "agent-runtime", ...body});
const indexed = (messages) =>
  messages.map((message, index) => ({index, message}));
const turn = (turnId, from, status) => ({
  turnId,
  from,
  status,
  source: {kind: "user"},
  startedAt: 1,
});
const active = (finished = [], step = 2) => ({
  turnId: "t2",
  step,
  startedAt: 1,
  finished,
});
const call = (id, name = "readFile") => ({id, name, input: {}});
const result = (callId, status = "success") => ({
  role: "tool",
  callId,
  name: "readFile",
  result: status === "pending" ? {status, operationId: callId} : {status},
});

const messages = indexed([
  {role: "user", content: "first turn"},
  {role: "assistant", content: "", calls: [call("old")]},
  {role: "user", content: "second turn"},
  {role: "assistant", content: "", calls: [call("a"), call("b", "runCommand")]},
  result("a"),
  {role: "assistant", content: "", calls: [call("c"), call("d")]},
]);
const turns = [turn("t1", 0, "failed"), turn("t2", 2, "running")];

test("the running turn's calls without a saved result are running", () => {
  const running = runningCalls(active(), messages, turns);
  assert.deepEqual(
    running.map(({id}) => id),
    ["b", "c", "d"],
  );
});

test("calls the turn reported finished are not running", () => {
  const running = runningCalls(active(["b", "c"]), messages, turns);
  assert.deepEqual(
    running.map(({id}) => id),
    ["d"],
  );
});

test("a background call runs until its background result is saved", () => {
  const background = indexed([
    {role: "user", content: "start a timer"},
    {role: "assistant", content: "", calls: [call("s", "sleep")]},
    result("s", "pending"),
  ]);
  const t = [turn("t2", 0, "running")];
  assert.deepEqual(
    runningCalls(active(), background, t).map(({id}) => id),
    ["s"],
  );
  const done = [
    ...background,
    {
      index: 3,
      message: {
        role: "user",
        content: note({
          type: "background-tool-result",
          operationId: "s",
          name: "sleep",
          result: {status: "success", output: null},
        }),
      },
    },
  ];
  assert.deepEqual(runningCalls(active(), done, t), []);
});

test("without the running turn's record, no call is running", () => {
  assert.deepEqual(runningCalls(active(), messages, [turns[0]]), []);
});

test("the status line names the running tools once each, or the step", () => {
  const running = [call("a"), call("b"), call("c", "runCommand")];
  assert.deepEqual(describeActivity(active(), running), {
    phase: "tools",
    message: "Running readFile, runCommand",
  });
  assert.deepEqual(describeActivity(active([], 3), []), {
    phase: "thinking",
    message: "Step 3",
  });
  assert.equal(
    describeActivity({...active(), interrupting: true}, running).phase,
    "stopping",
  );
});
