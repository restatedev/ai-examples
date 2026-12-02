// End-to-end tests: a real Restate server, the app's services and a scripted
// model (mock-model.mjs). Each test drives an agent through the ingress, the
// way the web app does, and checks the conversation Restate Harness saved, the turn
// records and the controller's state.
//
// Needs `restate-server` on the PATH; the tests are skipped without it.

import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {after, before, test} from "node:test";
import {setTimeout as sleep} from "node:timers/promises";

import {startMockModel} from "./mock-model.mjs";

const PORTS = {
  ingress: 18280,
  admin: 19270,
  node: 15322,
  pgsql: 19271,
  service: 19280,
  model: 14210,
};
const INGRESS = `http://127.0.0.1:${PORTS.ingress}`;
const ADMIN = `http://127.0.0.1:${PORTS.admin}`;
const available = spawnSync("restate-server", ["--version"]).status === 0;
const skip = available ? false : "restate-server is not installed";

const processes = [];
let model;
let dir;

function run(command, args, env) {
  const child = spawn(command, args, {
    env: {...process.env, ...env},
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.output = "";
  child.stdout.on("data", (chunk) => (child.output += chunk));
  child.stderr.on("data", (chunk) => (child.output += chunk));
  processes.push(child);
  return child;
}

async function until(check, what, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      // Not there yet.
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "agent-e2e-"));
  run("restate-server", ["--base-dir", dir], {
    RESTATE_LISTEN_MODE: "tcp",
    RESTATE_INGRESS__BIND_ADDRESS: `127.0.0.1:${PORTS.ingress}`,
    RESTATE_ADMIN__BIND_ADDRESS: `127.0.0.1:${PORTS.admin}`,
    RESTATE_ADMIN__QUERY_ENGINE__PGSQL_BIND_ADDRESS: `127.0.0.1:${PORTS.pgsql}`,
    RESTATE_BIND_ADDRESS: `127.0.0.1:${PORTS.node}`,
    RESTATE_ADVERTISED_ADDRESS: `http://127.0.0.1:${PORTS.node}`,
  });
  model = await startMockModel(PORTS.model);
  const modelId = "openai-compatible:scripted";
  run(process.execPath, ["--import", "tsx", "src/app.ts"], {
    PORT: String(PORTS.service),
    AGENT_MODEL: modelId,
    GUARDRAIL_MODEL: modelId,
    COMPACTOR_MODEL: modelId,
    // Low enough for the compaction scenario's long input to cross it.
    AGENT_COMPACT_AT_TOKENS: "20000",
    OPENAI_COMPATIBLE_BASE_URL: `http://127.0.0.1:${PORTS.model}/v1`,
    RESTATE_ADMIN_URL: ADMIN,
  });
  await until(
    async () => (await fetch(`${ADMIN}/health`)).ok,
    "the Restate admin API",
  );
  await until(async () => {
    const response = await fetch(`${ADMIN}/deployments`, {
      method: "POST",
      headers: {"content-type": "application/json"},
      body: JSON.stringify({uri: `http://127.0.0.1:${PORTS.service}`}),
    });
    return response.ok;
  }, "the service to register");
});

after(() => {
  for (const child of processes) child.kill();
  model?.close();
  if (dir) rmSync(dir, {recursive: true, force: true});
});

async function call(path, body) {
  const response = await fetch(`${INGRESS}/${path}`, {
    method: "POST",
    ...(body === undefined
      ? {}
      : {
          headers: {"content-type": "application/json"},
          body: JSON.stringify(body),
        }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

function agent(name) {
  const id = `${name}-${Math.random().toString(36).slice(2, 8)}`;
  const self = {
    id,
    ask: (message) => call(`Agent/${id}/ask`, {message}),
    steer: (message) => call(`Agent/${id}/steer`, {message}),
    interrupt: (reason, message) =>
      call(`Agent/${id}/interrupt`, {reason, ...(message ? {message} : {})}),
    activity: () => call(`Agent/${id}/activity`),
    approvals: () => call(`Agent/${id}/approvals`),
    resolve: (approvalId, approved) =>
      call(`Agent/${id}/resolveApproval`, {approvalId, approved}),
    profile: () => call(`Agent/${id}/profile`),
    updateProfile: (update) => call(`Agent/${id}/updateProfile`, update),
    children: () => call(`Agent/${id}/children`),
    history: () => call(`AgentSession/${id}/history`, {from: 0, limit: 100}),
    async idle(timeout) {
      await until(
        async () => {
          const now = await self.activity();
          return !now.active && now.queued.length === 0;
        },
        `${id} to become idle`,
        timeout,
      );
      return self.history();
    },
  };
  return self;
}

const roles = (page) => page.messages.map(({message}) => message.role);
const note = (page, type) =>
  page.messages.find(
    ({message}) =>
      message.role === "user" && message.content.includes(`"type":"${type}"`),
  );

test("a turn calls a tool and saves the conversation", {skip}, async () => {
  const a = agent("weather");
  assert.equal(
    (await a.ask("SCENARIO weather: how is Berlin?")).decision,
    "start",
  );
  const page = await a.idle();
  assert.deepEqual(roles(page), ["user", "assistant", "tool", "assistant"]);
  assert.equal(page.messages[2].message.result.status, "success");
  assert.equal(page.turns.length, 1);
  assert.equal(page.turns[0].status, "completed");
  assert.equal(page.turns[0].from, 0);
});

test("steering, queueing and interruption", {skip}, async () => {
  const a = agent("steer");
  await a.ask("SCENARIO sleep: start a long timer");
  // Restate Harness saves a batch's calls before they run.
  await until(
    async () =>
      (await a.history()).messages.some(({message}) =>
        message.calls?.some(({name}) => name === "sleep"),
      ),
    "the timer",
  );
  assert.deepEqual((await a.activity()).active?.finished, []);
  assert.equal(await a.steer("Please also say hi"), true);
  await until(
    async () => note(await a.history(), "steering"),
    "the steering note",
  );
  const queued = await a.ask("A queued question");
  assert.deepEqual(queued, {decision: "queue", position: 1});
  assert.equal((await a.activity()).queued.length, 1);
  assert.equal(await a.interrupt("User stopped the turn"), true);
  const page = await a.idle();
  const [first, second] = page.turns;
  assert.equal(first.status, "interrupted");
  assert.equal(first.reason, "User stopped the turn");
  assert.equal(second.status, "completed");
  assert.equal(page.messages[second.from].message.content, "A queued question");
});

test("a guardrail asks a human, who approves", {skip}, async () => {
  const a = agent("approve");
  await a.updateProfile({
    guardrails: [
      {id: "weather-needs-ok", rule: "Weather lookups need approval."},
    ],
  });
  await a.ask("SCENARIO guarded: weather in Berlin?");
  const [approval] = await until(async () => {
    const list = await a.approvals();
    return list.length > 0 && list;
  }, "the approval request");
  assert.equal(approval.guardrailId, "weather-needs-ok");
  assert.equal(approval.toolName, "getWeather");
  assert.deepEqual(approval.input, {city: "Berlin"});
  assert.equal(await a.resolve(approval.approvalId, true), true);
  const page = await a.idle();
  assert.equal(page.messages[2].message.result.status, "success");
  assert.deepEqual(await a.approvals(), []);
});

test("a guardrail asks a human, who rejects", {skip}, async () => {
  const a = agent("reject");
  await a.updateProfile({
    guardrails: [
      {id: "weather-needs-ok", rule: "Weather lookups need approval."},
    ],
  });
  await a.ask("SCENARIO guarded: weather in Berlin?");
  const [approval] = await until(async () => {
    const list = await a.approvals();
    return list.length > 0 && list;
  }, "the approval request");
  await a.resolve(approval.approvalId, false);
  const page = await a.idle();
  assert.equal(page.messages[2].message.result.status, "denied");
  assert.equal(page.turns[0].status, "completed");
});

test("a weather lookup for Paris waits for approval", {skip}, async () => {
  const a = agent("paris");
  await a.ask("SCENARIO paris: weather in Paris?");
  const [approval] = await until(async () => {
    const list = await a.approvals();
    return list.length > 0 && list;
  }, "the approval request");
  assert.equal(approval.guardrailId, "paris-weather");
  assert.equal(approval.toolName, "getWeather");
  assert.deepEqual(approval.input, {city: "Paris"});
  assert.equal(await a.resolve(approval.approvalId, true), true);
  const page = await a.idle();
  assert.equal(page.messages[2].message.result.status, "success");
  assert.deepEqual(await a.approvals(), []);
});

test("a memory saved by a tool shows in the profile", {skip}, async () => {
  const a = agent("memory");
  await a.ask("SCENARIO remember: my favorite color is blue");
  await a.idle();
  const {memories} = await a.profile();
  assert.deepEqual(memories, [{id: "mem0", description: "favorite color"}]);
});

test(
  "a failed turn is saved with a note, and the agent stays usable",
  {skip},
  async () => {
    const a = agent("fail");
    await a.ask("SCENARIO fail");
    let page = await a.idle();
    assert.equal(page.turns[0].status, "failed");
    assert.ok(
      note(page, "run-failed"),
      "Restate Harness saves a note on the failure",
    );
    await a.ask("hello again");
    page = await a.idle();
    assert.equal(page.turns[1].status, "completed");
  },
);

test(
  "a reply cut off at the output token limit is kept, and fails the turn",
  {skip},
  async () => {
    const a = agent("cutoff");
    await a.ask("SCENARIO cutoff");
    const page = await a.idle();
    assert.equal(page.turns[0].status, "failed");
    assert.match(page.turns[0].reason, /cut off at the output token limit/);
    const reply = page.messages.find(
      ({message}) => message.role === "assistant",
    );
    assert.equal(reply.message.content, "A reply that goes on and on");
    assert.equal(reply.message.cutOff, true);
    assert.ok(
      note(page, "run-failed"),
      "Restate Harness saves a note on the failure",
    );
  },
);

test(
  "a turn that outgrows its context stores a summary, and the next turn starts from it",
  {skip},
  async () => {
    const a = agent("compact");
    await a.ask(`SCENARIO compact ${"filler ".repeat(6_000)}`);
    let page = await a.idle();
    assert.equal(page.turns[0].status, "completed");
    // The history keeps every message; only what the model sees is summarized.
    assert.match(page.messages[0].message.content, /^SCENARIO compact filler/);
    await a.ask("SCENARIO after-compact");
    page = await a.idle();
    assert.equal(
      page.messages.at(-1).message.content,
      "summary:yes old-input:no",
    );
  },
);

test(
  "a child agent does a task and the parent gets its answer",
  {skip},
  async () => {
    const a = agent("parent");
    await a.ask("SCENARIO delegate: ask a helper");
    const page = await a.idle(60_000);
    const [child] = await a.children();
    assert.equal(child.name, "helper");
    assert.ok(
      note(page, "background-tool-result"),
      "the answer arrives as a background result",
    );
    const last = page.messages.at(-1).message;
    assert.match(last.content, /Child answer/);
    const childHistory = await call(`AgentSession/${child.agentId}/history`, {
      from: 0,
      limit: 100,
    });
    assert.equal(childHistory.turns[0].source.kind, "parent");
    // Only the parent gives a child tasks; the user may only stop its turn.
    await assert.rejects(
      call(`Agent/${child.agentId}/ask`, {message: "A task from the user"}),
      /403/,
    );
  },
);

/** Starts a turn that waits on a two-minute timer until it is stopped. */
async function startLongTurn(a) {
  await a.ask("SCENARIO sleep: start a long timer");
  await until(
    async () =>
      (await a.history()).messages.some(({message}) =>
        message.calls?.some(({name}) => name === "sleep"),
      ),
    "the timer",
  );
}

test(
  "an interrupt queues its replacement in the same call",
  {skip},
  async () => {
    const a = agent("replace");
    await startLongTurn(a);
    assert.equal(
      await a.interrupt("Changed my mind", "A replacement request"),
      true,
    );
    const page = await a.idle();
    const [first, second] = page.turns;
    assert.equal(first.status, "interrupted");
    assert.equal(second.status, "completed");
    assert.equal(
      page.messages[second.from].message.content,
      "A replacement request",
    );
  },
);

// Skipped until cancellation reaches the Restate Harness run: restate-sdk-gen does not
// wake a routine that waits on a channel when the invocation is cancelled,
// and the run waits on one, so a cancelled turn never ends.
const cancellationHangs =
  "a cancelled run never ends: sdk-gen does not wake a routine waiting on a channel";

test(
  "a cancelled turn does not run its steering again",
  {skip: skip || cancellationHangs},
  async () => {
    const a = agent("cancel");
    await startLongTurn(a);
    assert.equal(await a.steer("Please also say hi"), true);
    await until(
      async () => note(await a.history(), "steering"),
      "the steering note",
    );
    const {turnId} = (await a.activity()).active;
    const cancelled = await fetch(`${ADMIN}/invocations/${turnId}/cancel`, {
      method: "PATCH",
    });
    assert.ok(cancelled.ok, `cancel: ${cancelled.status}`);
    const page = await a.idle();
    assert.equal(
      page.turns.length,
      1,
      "the steering the turn took stays in it",
    );
    assert.equal(page.turns[0].status, "interrupted");
    assert.equal(page.turns[0].reason, "The turn was cancelled");
  },
);

test("a running turn takes at most 32 steering messages", {skip}, async () => {
  const a = agent("steering-cap");
  await startLongTurn(a);
  for (let i = 0; i < 32; i++) assert.equal(await a.steer(`Update ${i}`), true);
  await assert.rejects(a.steer("One too many"), /429/);
  await a.interrupt("Done");
  await a.idle(60_000);
});

test(
  "a recurring schedule does not stack while its message waits",
  {skip},
  async () => {
    const a = agent("coalesce");
    await startLongTurn(a);
    await call(`Agent/${a.id}/createSchedule`, {
      scheduleId: "tick",
      message: "Scheduled tick",
      delaySeconds: 1,
      repeatEverySeconds: 1,
      whenBusy: "queue",
    });
    await until(
      async () => (await a.activity()).queued.length > 0,
      "the first firing",
    );
    // Three more firings come due while the first one waits.
    await sleep(3_500);
    const {queued} = await a.activity();
    assert.equal(queued.filter(({source}) => source.id === "tick").length, 1);
    await call(`Agent/${a.id}/cancelSchedule`, {scheduleId: "tick"});
    await a.interrupt("Done");
    await a.idle();
  },
);

test("a schedule starts a turn of its own", {skip}, async () => {
  const a = agent("schedule");
  await a.ask("SCENARIO schedule: ping me in a second");
  await a.idle();
  const page = await until(async () => {
    const current = await a.history();
    return (
      current.turns.length === 2 &&
      current.turns[1].status === "completed" &&
      current
    );
  }, "the scheduled turn");
  assert.deepEqual(page.turns[1].source, {kind: "schedule", id: "ping"});
  assert.equal(page.messages.at(-1).message.content, "Pong.");
});
