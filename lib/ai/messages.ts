// Chat message types and limits shared by the chat route (server) and the chat UI (browser).
// No secrets or server code here; the tools are imported as a type only.

import type { InferUITools, UIMessage } from "ai";
import type { ChatTools } from "./tools";

/** What the server attaches to each assistant reply (shown under it, stored in messages.metadata). */
export type ChatMessageMetadata = {
  /** OpenRouter slug of the model that wrote the reply. */
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** What OpenRouter charged for the reply, in US dollars, across all of its steps. */
  costUsd?: number;
};

/** A chat message as useChat and the database (table `messages`) store it. */
export type ChatMessage = UIMessage<ChatMessageMetadata, never, InferUITools<ChatTools>>;

/** Longest question the chat accepts, in characters. */
export const MAX_QUESTION_LENGTH = 4000;

/** How many earlier messages of the conversation go to the model with each question. */
export const HISTORY_LIMIT = 20;

/**
 * Longest conversation title the app makes (the first question, shortened). Kept short for the
 * chat list; conversations.title itself allows up to 200 characters.
 */
export const CONVERSATION_TITLE_MAX_LENGTH = 80;

/** A conversation title from its first question: one line, at most CONVERSATION_TITLE_MAX_LENGTH. */
export function titleFromQuestion(question: string): string {
  const line = question.replace(/\s+/g, " ").trim();
  if (line.length <= CONVERSATION_TITLE_MAX_LENGTH) return line;
  return `${line.slice(0, CONVERSATION_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}

/** The text of a message's text parts. */
export function messageText(message: Pick<UIMessage, "parts">): string {
  return message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
}
