# Documentation

An agent app built on `@restatedev/agentlib`. An agent ID is all a client
needs; there is no account or login.

## Reading path

1. [The README](../README.md): why the architecture is durable end to end,
   what Restate, agentlib and the app each provide, how to run it, and how to
   customize it.
2. [Architecture](architecture.md): the controller and the session, a turn's
   flow, steering, approvals, sub-agents and the UI.
3. [Configuration](configuration.md): models, limits, MCP servers, the
   environment and the UI.
4. [Schedules](schedules.md) and [sandboxes](sandboxes.md): timers and the
   agent's persistent workspace.
5. [Compared with the original reference](compared-with-reference.md): what
   changed when the architecture moved to agentlib, and the agentlib changes
   the app would use.

[PROJECT.md](../PROJECT.md) maps the source tree.

## Source of truth

The wire schemas in `packages/libs/types/src/index.ts` and the service
contracts in `services.ts` define the exact shapes. The end-to-end tests in
`packages/libs/core/test/e2e.test.mjs` show the behavior.
