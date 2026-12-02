// A stand-in weather lookup, and the simplest tool: ordinary async code that
// Restate Harness runs as one journaled step, retried on failure. A replay reads the
// journaled result instead of calling it again.

import {setTimeout} from "node:timers/promises";

import {asyncTool} from "@restatedev/harness";
import {z} from "zod";

export const getWeather = asyncTool({
  description:
    "Get the current weather for one city. Call once per city; independent lookups can run in parallel.",
  input: z.object({
    city: z
      .string()
      .describe("City name, optionally including state or country."),
  }),
  describe: ({city}) => ({name: "Weather", details: {city}}),
  retry: {
    maxAttempts: 3,
    initialInterval: {milliseconds: 200},
    maxInterval: {seconds: 2},
  },
  async execute({city}, {signal}) {
    await setTimeout(200, undefined, {signal});
    const temperature = 10 + Math.floor(Math.random() * 31);
    return `${temperature}°C, sunny in ${city}`;
  },
});
