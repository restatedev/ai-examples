// Unit tests for the parts of the app that are plain functions: which tools a
// turn gets, the MCP and skill configuration, model IDs and the Restate Harness
// runtime notes.

import assert from "node:assert/strict";
import {test} from "node:test";

import {
  childTools,
  DEFAULT_AGENT_TOOLS,
  runtimeNote,
} from "@restate-agents/types";

import {readMcpServers} from "../src/integrations/mcp.ts";
import {frontmatter, repositorySkills} from "../src/integrations/skills.ts";
import {languageModel} from "../src/model/provider.ts";
import {isParisWeather} from "../src/session/guardrails.ts";
import {builtinCatalog, grantedBuiltins} from "../src/tools/index.ts";

const config = (overrides = {}) => ({
  guardrails: [],
  tools: DEFAULT_AGENT_TOOLS,
  webSearchEnabled: true,
  ...overrides,
});

test("an agent gets every built-in tool by default", () => {
  const names = Object.keys(grantedBuiltins(config(), false));
  assert.deepEqual(
    names,
    builtinCatalog.map(({name}) => name),
  );
});

test("a selection grants only the named tools", () => {
  const tools = {
    ...DEFAULT_AGENT_TOOLS,
    builtin: {mode: "selected", names: ["getWeather", "sleep"]},
  };
  assert.deepEqual(Object.keys(grantedBuiltins(config({tools}), false)), [
    "getWeather",
    "sleep",
  ]);
});

test("web tools need web search, and a child neither schedules nor has children", () => {
  const names = Object.keys(
    grantedBuiltins(config({webSearchEnabled: false}), true),
  );
  for (const name of [
    "webSearch",
    "research",
    "createSchedule",
    "createSubAgent",
    "messageSubAgent",
  ])
    assert.ok(!names.includes(name), name);
  assert.ok(names.includes("getWeather"));
});

test("a child agent never gets more tools than its parent", () => {
  const parent = {
    builtin: {mode: "selected", names: ["sleep", "webSearch"]},
    dynamic: {mode: "selected", names: ["Billing/refund"]},
    mcp: [{serverId: "docs", tools: {mode: "selected", names: ["search"]}}],
  };
  // Inheriting copies the parent's grants; a server connected later needs an
  // explicit grant to reach the child.
  assert.deepEqual(childTools(parent, null), {
    tools: {...parent, mcpDefault: "disabled"},
  });
  const narrower = {
    builtin: {mode: "selected", names: ["sleep"]},
    dynamic: {mode: "selected", names: []},
    mcp: [],
  };
  assert.deepEqual(
    childTools(parent, narrower).tools.builtin,
    narrower.builtin,
  );
  const wider = (change) => childTools(parent, {...narrower, ...change}).denied;
  assert.match(wider({builtin: {mode: "all"}}), /built-in/);
  assert.match(wider({dynamic: {mode: "all"}}), /Restate handler/);
  assert.match(
    wider({mcp: [{serverId: "docs", tools: {mode: "all"}}]}),
    /"docs"/,
  );
});

test("a child can get an MCP server that its parent reaches by default", () => {
  const child = {
    ...DEFAULT_AGENT_TOOLS,
    mcp: [{serverId: "crm", tools: {mode: "all"}}],
  };
  assert.deepEqual(childTools(DEFAULT_AGENT_TOOLS, child).tools.mcp, child.mcp);
  const closed = {...DEFAULT_AGENT_TOOLS, mcpDefault: "disabled"};
  assert.match(childTools(closed, child).denied, /"crm"/);
});

test("MCP servers are read from MCP_SERVERS_JSON", () => {
  const servers = [
    {
      id: "docs",
      url: "https://mcp.example.com/mcp",
      protocol: "stateless",
      tokenEnv: "DOCS_MCP_TOKEN",
    },
  ];
  assert.deepEqual(
    readMcpServers({MCP_SERVERS_JSON: JSON.stringify(servers)}),
    servers,
  );
  assert.deepEqual(readMcpServers({}), []);
});

test("an invalid MCP configuration is rejected without echoing it", () => {
  for (const value of [
    "not json",
    JSON.stringify([
      {id: "a", url: "https://user:secret@example.com", protocol: "stateless"},
    ]),
    JSON.stringify([
      {
        id: "a",
        url: "https://a.example",
        protocol: "stateless",
        tokenEnv: "OPENAI_API_KEY",
      },
    ]),
    JSON.stringify([
      {id: "a", url: "https://a.example", protocol: "stateless"},
      {id: "a", url: "https://b.example", protocol: "stateless"},
    ]),
  ])
    assert.throws(
      () => readMcpServers({MCP_SERVERS_JSON: value}),
      (error) =>
        /Invalid MCP_SERVERS_JSON/.test(error.message) &&
        !error.message.includes("secret"),
    );
});

test("a model ID names a known provider", () => {
  assert.ok(languageModel("openai:gpt-test"));
  assert.throws(() => languageModel("gpt-test"), /provider:model/);
  assert.throws(() => languageModel("unknown:model"), /provider:model/);
  assert.throws(
    () => languageModel("openai-compatible:local"),
    /OPENAI_COMPATIBLE_BASE_URL/,
  );
});

test("runtime notes are told apart from the user's own text", () => {
  const note = (body) => JSON.stringify({source: "agent-runtime", ...body});
  assert.equal(runtimeNote("Hello"), undefined);
  assert.equal(runtimeNote('{"a": 1}'), undefined);
  assert.deepEqual(runtimeNote(note({type: "steering", message: "hi"})), {
    type: "steering",
    message: "hi",
  });
  assert.deepEqual(runtimeNote(note({type: "run-failed", message: "boom"})), {
    type: "run-failed",
    message: "boom",
  });
  assert.equal(
    runtimeNote(
      note({
        type: "background-tool-result",
        operationId: "c1",
        name: "sleep",
        result: {},
      }),
    ).type,
    "background-tool-result",
  );
});

test("a SKILL.md frontmatter gives the name and the folded description", () => {
  const {fields, body} = frontmatter(
    '---\nname: demo\ndescription: >\n  Line one\n  line two.\nversion: "2"\n---\n# Body\n',
  );
  assert.deepEqual(fields, {
    name: "demo",
    description: "Line one line two.",
    version: "2",
  });
  assert.equal(body, "# Body\n");
});

test("skills come only from a valid repository and stay inside a skill's folder", async () => {
  assert.equal(repositorySkills(""), undefined);
  assert.throws(() => repositorySkills("not a repo"), /SKILLS_REPOSITORY/);
  const source = repositorySkills("restatedev/skills#main");
  const skill = {
    name: "demo",
    description: "d",
    location: "https://raw.test/x/",
  };
  const signal = new AbortController().signal;
  for (const path of ["../secret", "/etc/passwd", "a/../../b"])
    await assert.rejects(
      source.read(skill, path, {signal}),
      /Invalid skill file path/,
    );
});

test("only a weather lookup for Paris needs approval in code", () => {
  const weather = (city) => ({name: "getWeather", input: {city}});
  assert.equal(isParisWeather(weather("Paris")), true);
  assert.equal(isParisWeather(weather("paris, France")), true);
  assert.equal(isParisWeather(weather("Berlin")), false);
  assert.equal(isParisWeather(weather("Parisot")), false);
  assert.equal(
    isParisWeather({name: "webSearch", input: {query: "Paris"}}),
    false,
  );
});
