// Model names and display helpers, safe to import anywhere (no secrets here).

// Defaults are free OpenRouter models (no credits needed, but rate-limited: roughly 20 requests
// a minute and 50 a day on an account that never bought credits). With credits, set e.g.
// OPENROUTER_CHAT_MODEL=anthropic/claude-haiku-5.5 and
// OPENROUTER_EMBEDDING_MODEL=openai/text-embedding-3-small in .env.local.

/** Chat model used when OPENROUTER_CHAT_MODEL isn't set. Must support tool calling. */
export const DEFAULT_CHAT_MODEL = "nvidia/nemotron-3.5-super-vl:free";

/** Embedding model used when OPENROUTER_EMBEDDING_MODEL isn't set. */
export const DEFAULT_EMBEDDING_MODEL = "nvidia/nemotron-3.5-embed-1b:free";

/**
 * Size every embedding model is asked for; matches documents.embedding vector(1536). The model
 * must support choosing its output size (openai/text-embedding-3-* and the Nemotron embed
 * models do). Each chunk records its model, so changing models re-embeds everything.
 */
export const EMBEDDING_DIMENSIONS = 1536;

/**
 * An OpenRouter slug in readable form: "anthropic/claude-haiku-5.5" → "Claude Haiku 5.5
 * (Anthropic)". Unknown shapes are shown as they are.
 */
export function formatModelName(slug: string): string {
  const [vendor, model] = slug.split("/", 2);
  if (!vendor || !model) return slug;
  const words = (text: string) =>
    text
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((word) => {
        if (/^(gpt|vl|ai)$/i.test(word)) return word.toUpperCase();
        if (/^\d/.test(word)) return word;
        return word[0].toUpperCase() + word.slice(1);
      })
      .join(" ");
  const free = model.endsWith(":free") ? ", free" : "";
  return `${words(model.replace(/:.*$/, ""))} (${words(vendor)}${free})`;
}

/** A cost in US dollars, readable at tiny amounts: "free", "$0.0004", "<$0.0001", "$0.12". */
export function formatCost(usd: number): string {
  if (usd <= 0) return "free";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
