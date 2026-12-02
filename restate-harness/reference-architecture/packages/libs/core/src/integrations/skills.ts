// Skills from a public GitHub repository, as a Restate Harness `SkillSource`.
// SKILLS_REPOSITORY names it as "owner/repo" or "owner/repo#ref". Every
// SKILL.md in the repository is a skill, named and described by its
// frontmatter. A listing pins the commit it read, so the skill's loads and
// file reads in a turn, and their replays, see the same version.
//
// Restate Harness journals each call. The listing is also kept in memory for a few
// minutes, because GitHub allows 60 unauthenticated API requests per hour.

import type {SkillSource, SkillSummary} from "@restatedev/harness";
import {TerminalError} from "@restatedev/restate-sdk";

const REPOSITORY = /^([\w.-]+\/[\w.-]+)(?:#(.+))?$/;
const LIST_TTL_MS = 10 * 60_000;
const MAX_SKILLS = 32;

/** The configured skill repository, or none. Throws on an invalid setting. */
export function repositorySkills(
  spec = process.env.SKILLS_REPOSITORY?.trim(),
): SkillSource | undefined {
  if (!spec) return undefined;
  const match = REPOSITORY.exec(spec);
  if (!match)
    throw new Error(
      `SKILLS_REPOSITORY must be "owner/repo" or "owner/repo#ref", not "${spec}"`,
    );
  const [, repo, ref = "HEAD"] = match;
  let cached: {at: number; skills: SkillSummary[]} | undefined;

  return {
    async list({signal}) {
      if (cached && Date.now() - cached.at < LIST_TTL_MS) return cached.skills;
      const sha = await get(
        `https://api.github.com/repos/${repo}/commits/${ref}`,
        signal,
        "application/vnd.github.sha",
      );
      const {tree} = JSON.parse(
        await get(
          `https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`,
          signal,
        ),
      ) as {tree: {path: string; type: string}[]};
      const folders = tree
        .filter(
          ({path, type}) => type === "blob" && /(^|\/)SKILL\.md$/.test(path),
        )
        .map(({path}) => path.slice(0, -"SKILL.md".length))
        .slice(0, MAX_SKILLS);
      const skills = await Promise.all(
        folders.map(async (folder) => {
          const location = `https://raw.githubusercontent.com/${repo}/${sha}/${folder}`;
          const {fields} = frontmatter(
            await get(`${location}SKILL.md`, signal),
          );
          return {
            name: fields.name ?? "",
            description: fields.description ?? "",
            location,
          };
        }),
      );
      cached = {at: Date.now(), skills};
      return skills;
    },

    async load(skill, {signal}) {
      return frontmatter(await get(`${skill.location}SKILL.md`, signal)).body;
    },

    async read(skill, path, {signal}) {
      if (path.startsWith("/") || path.split("/").includes(".."))
        throw new TerminalError(`Invalid skill file path: ${path}`);
      return get(`${skill.location}${path}`, signal);
    },
  };
}

async function get(url: string, signal: AbortSignal, accept?: string) {
  const response = await fetch(url, {
    signal,
    headers: accept ? {accept} : {},
  });
  if (response.ok) return response.text();
  const message = `GET ${url} returned ${response.status}`;
  // A missing file or a rate limit does not go away within a few retries.
  if (response.status >= 400 && response.status < 500)
    throw new TerminalError(message);
  throw new Error(message);
}

/** The `key: value` fields of a SKILL.md frontmatter, including folded `>` and literal `|` values. */
export function frontmatter(source: string): {
  fields: Record<string, string>;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[^\S\n]*(?:\r?\n|$)/.exec(source);
  if (!match) return {fields: {}, body: source};
  const fields: Record<string, string> = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const field = /^([\w-]+):\s*(.*)$/.exec(lines[i]);
    if (!field) continue;
    let value = field[2].trim();
    if (/^[>|][-+]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && /^(\s+\S|\s*$)/.test(lines[i + 1]))
        block.push(lines[++i].trim());
      value = block.join(value.startsWith(">") ? " " : "\n").trim();
    }
    fields[field[1]] = value.replace(/^(["'])(.*)\1$/, "$2");
  }
  return {fields, body: source.slice(match[0].length)};
}
