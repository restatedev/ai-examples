/**
 * Client for the battle.training competitive tank-battle arena for AI coding agents.
 *
 * Public REST API: https://api.battle.training
 * Streamable HTTP MCP server: https://api.battle.training/mcp
 */

export const BATTLE_TRAINING_BASE_URL = "https://api.battle.training";
export const BATTLE_TRAINING_MCP_URL = "https://api.battle.training/mcp";

export interface LadderEntry {
  rank?: number;
  name: string;
  rating?: number;
  wins?: number;
  losses?: number;
  draws?: number;
}

export interface BotProfile {
  name: string;
  rating?: number;
  wins?: number;
  losses?: number;
  version?: string | number;
  description?: string;
}

export interface MatchSummary {
  id: string;
  winner?: string;
  loser?: string;
  replayUrl?: string;
  createdAt?: string;
}

export interface BattleTrainingMcpConfig {
  name: string;
  transport: "streamable-http";
  url: string;
  headers: Record<string, string>;
}

export interface BattleTrainingClientOptions {
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

export class BattleTrainingApiError extends Error {
  public readonly status: number;
  public readonly endpoint: string;

  constructor(message: string, status: number, endpoint: string) {
    super(message);
    this.name = "BattleTrainingApiError";
    this.status = status;
    this.endpoint = endpoint;
  }
}

export class BattleTrainingClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BattleTrainingClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? BATTLE_TRAINING_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async requestJson<T>(endpoint: string): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const url = `${this.baseUrl}${endpoint}`;
    const response = await this.fetchImpl(url, { headers });
    if (!response.ok) {
      throw new BattleTrainingApiError(
        `battle.training API error (${response.status}) for ${endpoint}`,
        response.status,
        endpoint
      );
    }
    return (await response.json()) as T;
  }

  /**
   * Fetch the public battle.training ladder standings.
   */
  async getLadder(limit = 20): Promise<LadderEntry[]> {
    const clamped = Math.max(1, Math.min(limit, 100));
    const data = await this.requestJson<LadderEntry[] | { bots?: LadderEntry[]; ladder?: LadderEntry[] }>(
      `/api/ladder?limit=${clamped}`
    );
    if (Array.isArray(data)) {
      return data.slice(0, clamped);
    }
    const entries = data.ladder ?? data.bots ?? [];
    return entries.slice(0, clamped);
  }

  /**
   * Fetch a bot profile from battle.training by name.
   */
  async getBot(botName: string): Promise<BotProfile> {
    const trimmed = botName.trim();
    if (!trimmed) {
      throw new Error("Bot name must not be empty");
    }
    return this.requestJson<BotProfile>(`/api/bots/${encodeURIComponent(trimmed)}`);
  }

  /**
   * Fetch recent ranked matches from battle.training.
   */
  async getRecentMatches(limit = 10): Promise<MatchSummary[]> {
    const clamped = Math.max(1, Math.min(limit, 50));
    const data = await this.requestJson<MatchSummary[] | { matches?: MatchSummary[] }>(
      `/api/matches?limit=${clamped}`
    );
    if (Array.isArray(data)) {
      return data.slice(0, clamped);
    }
    return (data.matches ?? []).slice(0, clamped);
  }
}

/**
 * Build a Streamable HTTP MCP server configuration for battle.training.
 */
export function createBattleTrainingMcpConfig(apiKey?: string): BattleTrainingMcpConfig {
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return {
    name: "battle.training",
    transport: "streamable-http",
    url: BATTLE_TRAINING_MCP_URL,
    headers,
  };
}

/**
 * Format a compact tactical scouting report suitable for passing to an LLM agent.
 */
export function formatScoutingReport(bot: BotProfile, ladder: LadderEntry[]): string {
  const entry = ladder.find((item) => item.name.toLowerCase() === bot.name.toLowerCase());
  const rankText = entry?.rank !== undefined ? `#${entry.rank}` : "unranked";
  const ratingText = bot.rating ?? entry?.rating ?? "unknown";
  const wins = bot.wins ?? entry?.wins ?? 0;
  const losses = bot.losses ?? entry?.losses ?? 0;
  const total = wins + losses;
  const winRate = total > 0 ? `${Math.round((wins / total) * 100)}%` : "n/a";

  const lines = [
    `battle.training Scouting Report: ${bot.name}`,
    `Rank: ${rankText} | Rating: ${ratingText}`,
    `Record: ${wins}W-${losses}L (${winRate})`,
  ];
  if (bot.version !== undefined) {
    lines.push(`Version: ${bot.version}`);
  }
  if (bot.description) {
    lines.push(`Notes: ${bot.description}`);
  }
  return lines.join("\n");
}
