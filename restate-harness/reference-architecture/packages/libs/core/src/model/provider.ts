// The configured models as Restate Harness models. The Restate Harness `aiModel` runs each
// call as a journaled step through the AI SDK; this file only picks the
// provider for a "provider:model" ID.

import {anthropic} from "@ai-sdk/anthropic";
import {createDeepSeek} from "@ai-sdk/deepseek";
import {google} from "@ai-sdk/google";
import {openai} from "@ai-sdk/openai";
import {createOpenAICompatible} from "@ai-sdk/openai-compatible";
import {xai} from "@ai-sdk/xai";
import type {Model} from "@restatedev/harness";
import {aiModel} from "@restatedev/harness/provider";
import {TerminalError} from "@restatedev/restate-sdk";

import {agentConfig} from "../agent-config.js";

type LanguageModel = Parameters<typeof aiModel>[0]["model"];

/**
 * The providers a model ID may name. Each reads its API key from the
 * environment when a call is made (OPENAI_API_KEY, ANTHROPIC_API_KEY,
 * GOOGLE_GENERATIVE_AI_API_KEY, XAI_API_KEY, DEEPSEEK_API_KEY).
 */
const PROVIDERS: Record<string, (model: string) => unknown> = {
  openai,
  anthropic,
  google,
  xai,
  deepseek: createDeepSeek({baseURL: "https://api.deepseek.com/beta"}),
  "openai-compatible": openAICompatible,
};

/**
 * Any server that speaks the OpenAI chat completions API: Ollama, vLLM and LM
 * Studio, or a router such as OpenRouter. OPENAI_COMPATIBLE_BASE_URL names the
 * server; OPENAI_COMPATIBLE_API_KEY is optional.
 */
function openAICompatible(model: string) {
  const baseURL = process.env.OPENAI_COMPATIBLE_BASE_URL;
  if (!baseURL)
    throw new TerminalError(
      `model "openai-compatible:${model}" needs OPENAI_COMPATIBLE_BASE_URL`,
    );
  return createOpenAICompatible({
    name: "openai-compatible",
    baseURL,
    apiKey: process.env.OPENAI_COMPATIBLE_API_KEY,
    supportsStructuredOutputs: true,
  })(model);
}

/** Resolves a "provider:model" ID to its AI SDK model. */
export function languageModel(id: string): LanguageModel {
  const separator = id.indexOf(":");
  const provider = id.slice(0, separator);
  const model = id.slice(separator + 1);
  if (separator < 1 || !model || !Object.hasOwn(PROVIDERS, provider)) {
    const known = Object.keys(PROVIDERS).join(", ");
    throw new TerminalError(
      `model "${id}" must be "provider:model", where the provider is one of: ${known}`,
    );
  }
  // The app and Restate Harness may resolve different AI SDK versions; the provider
  // specification they share is what matters.
  return PROVIDERS[provider](model) as LanguageModel;
}

/**
 * A model created on its first call, so a misconfigured provider fails the
 * call that needs it rather than the service's startup.
 */
function configuredModel(id: string): Model {
  let model: Model | undefined;
  return (request) => {
    model ??= aiModel({
      model: languageModel(id),
      retry: {
        maxAttempts: 5,
        initialInterval: {seconds: 1},
        exponentiationFactor: 2,
        maxInterval: {seconds: 30},
      },
      // OpenAI would otherwise store every response on its side.
      providerOptions: {openai: {store: false}},
    });
    return model(request);
  };
}

export const models = {
  agent: configuredModel(agentConfig.models.agent),
  guardrail: configuredModel(agentConfig.models.guardrail),
  compactor: configuredModel(agentConfig.models.compactor),
};
