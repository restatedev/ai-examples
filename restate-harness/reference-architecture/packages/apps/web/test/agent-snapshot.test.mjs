import assert from "node:assert/strict";
import {test} from "node:test";

import {historyCursor, mergeAgentSnapshot} from "../src/agent-snapshot.ts";
import {
  loadAgentSnapshot,
  syncAgentSnapshot,
} from "../src/server/agent-snapshot.ts";

function notification(revision = 1, versions = {}) {
  return {
    revision,
    versions: {
      history: 0,
      activity: 0,
      profile: 0,
      approvals: 0,
      schedules: 0,
      ...versions,
    },
  };
}

const message = (index) => ({
  index,
  message: {role: "assistant", content: `m${index}`},
});

/** A page of `count` messages from `from`, as AgentSession.history returns it. */
function page(from, count, turns = []) {
  return {
    messages: Array.from({length: count}, (_, offset) =>
      message(from + offset),
    ),
    next: from + count,
    turns,
  };
}

const idle = {active: null, queued: []};

function fixture(overrides = {}) {
  const calls = [];
  const implementations = {
    notifications: async () => notification(),
    watch: async () => notification(),
    profile: async () => ({
      guardrails: [],
      tools: {},
      webSearchEnabled: true,
      memories: [],
    }),
    approvals: async () => [],
    schedules: async () => [],
    metadata: async () => ({name: "demo"}),
    children: async () => [],
    activity: async () => idle,
    history: async (from) => page(from, 0),
    ...overrides,
  };
  const client = Object.fromEntries(
    Object.entries(implementations).map(([name, implementation]) => [
      name,
      (...args) => {
        calls.push([name, ...args]);
        return implementation(...args);
      },
    ]),
  );
  return {client, calls};
}

const signal = () => new AbortController().signal;

test("load reads every part, and history page by page from the start", async () => {
  const {client, calls} = fixture({
    history: async (from) => (from === 0 ? page(0, 100) : page(100, 3)),
  });
  const snapshot = await loadAgentSnapshot(client, signal());
  assert.equal(snapshot.history.messages.length, 103);
  assert.equal(snapshot.history.next, 103);
  assert.deepEqual(snapshot.activity, idle);
  assert.deepEqual(
    calls.filter(([name]) => name === "history").map(([, from]) => from),
    [0, 100],
  );
});

test("sync reads only the topics that changed", async () => {
  const since = notification(1);
  const {client, calls} = fixture({
    watch: async () => notification(2, {activity: 2, history: 2}),
    history: async (from) => page(from, 2),
  });
  const update = await syncAgentSnapshot(client, since, 7, {signal: signal()});
  assert.deepEqual(update.activity, idle);
  assert.deepEqual(
    update.history.messages.map(({index}) => index),
    [7, 8],
  );
  assert.equal(update.profile, undefined);
  assert.equal(update.approvals, undefined);
  assert.ok(!calls.some(([name]) => name === "profile"));
});

test("merge keeps each message once and updates turn records", () => {
  const running = {
    turnId: "t1",
    from: 0,
    status: "running",
    source: {kind: "user"},
    startedAt: 1,
  };
  const current = {
    notification: notification(1),
    activity: idle,
    history: page(0, 3, [running]),
  };
  const ended = {...running, status: "completed", endedAt: 2};
  const merged = mergeAgentSnapshot(current, {
    notification: notification(2),
    history: page(1, 4, [ended]),
  });
  assert.deepEqual(
    merged.history.messages.map(({index}) => index),
    [0, 1, 2, 3, 4],
  );
  assert.equal(merged.history.next, 5);
  assert.deepEqual(merged.history.turns, [ended]);
});

test("merge ignores an update older than the current watermark", () => {
  const current = {notification: notification(5), history: page(0, 1)};
  const merged = mergeAgentSnapshot(current, {
    notification: notification(4),
    history: page(0, 9),
  });
  assert.equal(merged, current);
});

test("the cursor rereads from the first running turn", () => {
  const turns = [
    {
      turnId: "a",
      from: 0,
      status: "completed",
      source: {kind: "user"},
      startedAt: 1,
    },
    {
      turnId: "b",
      from: 4,
      status: "running",
      source: {kind: "user"},
      startedAt: 2,
    },
  ];
  assert.equal(historyCursor(page(0, 9, turns)), 4);
  assert.equal(historyCursor(page(0, 9, turns.slice(0, 1))), 9);
});
