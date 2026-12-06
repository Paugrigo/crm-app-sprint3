// Saved chats with the AI assistant, stored in Supabase (tables `conversations` and
// `messages`). The chat route (app/api/chat/route.ts) writes them on the server; this module
// reads them in the browser as the signed-in user, so RLS applies. Browser-only: see
// lib/remote-store.ts.

import type { ChatMessage, ChatMessageMetadata } from "./ai/messages";
import { isUuid } from "./meetings";
import { createKeyedRemoteStore, createRemoteStore, invalidate } from "./remote-store";
import { getSupabase } from "./supabase/client";

export type Conversation = {
  id: string;
  title: string;
  updatedAt: string;
};

/** How many conversations the chat list shows (most recently active first). */
export const CONVERSATIONS_LIMIT = 50;

/** How many messages of one conversation are loaded (the latest ones). */
const MESSAGES_LIMIT = 200;

async function fetchConversations(): Promise<Conversation[]> {
  const { data, error } = await getSupabase()
    .from("conversations")
    .select("id, title, updated_at")
    .order("updated_at", { ascending: false })
    .order("id")
    .limit(CONVERSATIONS_LIMIT)
    .returns<{ id: string; title: string; updated_at: string }[]>();
  if (error) throw error;
  return data.map((row) => ({ id: row.id, title: row.title, updatedAt: row.updated_at }));
}

// updated_at changes whenever a message is added, so this reads `messages` too (for ordering).
const conversationsStore = createRemoteStore(fetchConversations, {
  tables: ["conversations", "messages"],
});

/** The signed-in user's latest conversations, most recently active first. Suspends until loaded. */
export const useConversations = conversationsStore.useValue;

export type ConversationWithMessages = {
  title: string;
  messages: ChatMessage[];
};

async function fetchConversation(id: string): Promise<ConversationWithMessages | null> {
  // Not an ID at all: no conversation has it.
  if (!isUuid(id)) return null;
  const supabase = getSupabase();
  const [conversation, messages] = await Promise.all([
    supabase.from("conversations").select("title").eq("id", id).maybeSingle<{ title: string }>(),
    supabase
      .from("messages")
      .select("id, role, parts, metadata")
      .eq("conversation_id", id)
      .order("created_at", { ascending: false })
      .limit(MESSAGES_LIMIT)
      .returns<
        {
          id: string;
          role: ChatMessage["role"];
          parts: ChatMessage["parts"];
          metadata: ChatMessageMetadata | null;
        }[]
      >(),
  ]);
  if (conversation.error) throw conversation.error;
  if (messages.error) throw messages.error;
  if (!conversation.data) return null;
  return {
    title: conversation.data.title,
    messages: messages.data
      .reverse()
      .map(({ id, role, parts, metadata }) => ({ id, role, parts, metadata: metadata ?? undefined })),
  };
}

const conversationStore = createKeyedRemoteStore(fetchConversation, {
  tables: ["conversations", "messages"],
});

/**
 * One conversation with its messages, or null if there's none: new chats (no message sent
 * yet), unknown IDs, and other users' conversations (which RLS hides) look the same.
 */
export function useConversation(id: string): ConversationWithMessages | null {
  return conversationStore.useValue(id);
}

/** Reloads the chat stores after the chat route saved a question and its reply. */
export function conversationChanged(): Promise<void> {
  return invalidate("conversations", "messages");
}

/** Deletes a conversation and its messages. Throws if deleting fails. */
export async function deleteConversation(id: string) {
  try {
    const { error } = await getSupabase().from("conversations").delete().eq("id", id);
    if (error) throw error;
  } finally {
    // Its messages go with it (on delete cascade).
    await invalidate("conversations", "messages");
  }
}
