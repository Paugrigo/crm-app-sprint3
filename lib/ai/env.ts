import "server-only";

// OpenRouter settings. The API key is a secret: it's read only on the server (this module
// can't be imported into browser code, see "server-only"), never has a NEXT_PUBLIC_ prefix,
// and lives in .env.local (gitignored) or the hosting provider's environment settings.

import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { DEFAULT_CHAT_MODEL, DEFAULT_EMBEDDING_MODEL, EMBEDDING_DIMENSIONS } from "./models";

/** Whether OPENROUTER_API_KEY is set. */
export function isConfigured(): boolean {
  return Boolean(process.env.OPENROUTER_API_KEY);
}

function apiKey(): string {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set.");
  return key;
}

/** The chat model's OpenRouter slug: OPENROUTER_CHAT_MODEL, or the default. */
export function chatModelId(): string {
  return process.env.OPENROUTER_CHAT_MODEL?.trim() || DEFAULT_CHAT_MODEL;
}

function provider() {
  return createOpenRouter({ apiKey: apiKey(), compatibility: "strict", appName: "Meeting log" });
}

/** The chat model, with OpenRouter usage accounting on so each reply reports its cost. */
export function chatModel() {
  return provider()(chatModelId(), { usage: { include: true } });
}

/** The embedding model's OpenRouter slug: OPENROUTER_EMBEDDING_MODEL, or the default. */
export function embeddingModelId(): string {
  return process.env.OPENROUTER_EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL;
}

/** The embedding model, asked for EMBEDDING_DIMENSIONS (the documents.embedding column). */
export function embeddingModel() {
  return provider().textEmbeddingModel(embeddingModelId(), {
    extraBody: { dimensions: EMBEDDING_DIMENSIONS },
  });
}
