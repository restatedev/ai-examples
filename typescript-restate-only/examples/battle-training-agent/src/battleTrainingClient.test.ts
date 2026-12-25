import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BATTLE_TRAINING_MCP_URL,
  BattleTrainingApiError,
  BattleTrainingClient,
  createBattleTrainingMcpConfig,
  formatScoutingReport,
} from "./battleTrainingClient.ts";

function mockResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("BattleTrainingClient", () => {
  it("parses ladder entries from a wrapped object response", async () => {
    const client = new BattleTrainingClient({
      fetchImpl: async (url) => {
        assert.equal(url, "https://api.battle.training/api/ladder?limit=2");
        return mockResponse({
          ladder: [
            { rank: 1, name: "alpha-tank", rating: 1720, wins: 12, losses: 3 },
            { rank: 2, name: "beta-scout", rating: 1680, wins: 10, losses: 5 },
            { rank: 3, name: "gamma-drone", rating: 1610, wins: 8, losses: 7 },
          ],
        });
      },
    });

    const ladder = await client.getLadder(2);
    assert.equal(ladder.length, 2);
    assert.equal(ladder[0].name, "alpha-tank");
    assert.equal(ladder[1].rating, 1680);
  });

  it("sends Authorization header when apiKey is provided and fetches bot profile", async () => {
    const client = new BattleTrainingClient({
      apiKey: "test-key",
      fetchImpl: async (url, init) => {
        assert.equal(url, "https://api.battle.training/api/bots/alpha-tank");
        const headers = init?.headers as Record<string, string>;
        assert.equal(headers.Authorization, "Bearer test-key");
        return mockResponse({
          name: "alpha-tank",
          rating: 1720,
          wins: 12,
          losses: 3,
          version: 4,
          description: "Combined-arms kiting bot",
        });
      },
    });

    const bot = await client.getBot("alpha-tank");
    assert.equal(bot.name, "alpha-tank");
    assert.equal(bot.version, 4);
  });

  it("throws BattleTrainingApiError on non-OK HTTP responses", async () => {
    const client = new BattleTrainingClient({
      fetchImpl: async () => mockResponse({ error: "not found" }, 404),
    });

    await assert.rejects(
      () => client.getBot("missing-bot"),
      (err: unknown) => {
        assert.ok(err instanceof BattleTrainingApiError);
        assert.equal(err.status, 404);
        assert.equal(err.endpoint, "/api/bots/missing-bot");
        return true;
      }
    );
  });

  it("fetches recent matches and creates Streamable HTTP MCP config", async () => {
    const client = new BattleTrainingClient({
      fetchImpl: async (url) => {
        assert.equal(url, "https://api.battle.training/api/matches?limit=1");
        return mockResponse({
          matches: [{ id: "m-1", winner: "alpha-tank", loser: "beta-scout" }],
        });
      },
    });

    const matches = await client.getRecentMatches(1);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].winner, "alpha-tank");

    const config = createBattleTrainingMcpConfig("my-key");
    assert.equal(config.name, "battle.training");
    assert.equal(config.transport, "streamable-http");
    assert.equal(config.url, BATTLE_TRAINING_MCP_URL);
    assert.equal(config.headers.Authorization, "Bearer my-key");
  });

  it("formats a scouting report for an agent prompt", () => {
    const report = formatScoutingReport(
      { name: "alpha-tank", rating: 1720, wins: 12, losses: 3, version: 4 },
      [{ rank: 1, name: "alpha-tank", rating: 1720, wins: 12, losses: 3 }]
    );
    assert.match(report, /battle\.training Scouting Report: alpha-tank/);
    assert.match(report, /Rank: #1 \| Rating: 1720/);
    assert.match(report, /Record: 12W-3L \(80%\)/);
  });
});
