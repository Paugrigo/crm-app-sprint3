import "server-only";

// Keeps the RAG content (table `documents`) in step with the user's meetings: each meeting is
// split into chunks (name, date, and participants repeated on every chunk, then a piece of the
// notes), the chunks are embedded via OpenRouter with the configured embedding model (see
// embeddingModelId() in ./env.ts), and the meeting's chunks are replaced in one database call.
//
// Runs on the server as the signed-in user (the Supabase client carries their session), so RLS
// limits it to their own meetings. The chat route (app/api/chat/route.ts) calls it before every
// reply for a few of the newest stale meetings, so recent edits are always searchable, and again
// after the reply (in the background) for the rest, e.g. after importing a large backup.
//
// Tag names aren't embedded; search results read them live instead, so renaming a tag needs no
// re-indexing. Chunks record their embedding model; after switching models
// (OPENROUTER_EMBEDDING_MODEL) every meeting is re-embedded the same way.

import type { SupabaseClient } from "@supabase/supabase-js";
import { embedMany } from "ai";
import { embeddingModel, embeddingModelId } from "./env";

/** Characters of notes per chunk, and how many the next chunk repeats for context. */
const CHUNK_SIZE = 1500;
const CHUNK_OVERLAP = 200;

/** Limits for one indexStaleMeetings() call. */
export type IndexingLimits = {
  /** Meetings embedded per round (one embedding request per round). */
  batchSize: number;
  /** Most rounds. */
  maxRounds: number;
  /** No new round starts after this many milliseconds. */
  budgetMs: number;
};

type MeetingToIndex = {
  id: string;
  name: string;
  date: string;
  participants: string[];
  notes: string;
  updated_at: string;
};

/** Splits text into pieces of about `size` characters, preferring paragraph and sentence ends. */
export function splitText(text: string, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP): string[] {
  const clean = text.trim();
  if (clean.length <= size) return clean ? [clean] : [];

  const pieces: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      // Break at the last paragraph, line, or sentence end in the second half of the window.
      const window = clean.slice(start, end);
      const breakAt = Math.max(
        window.lastIndexOf("\n\n"),
        window.lastIndexOf("\n"),
        window.lastIndexOf(". "),
      );
      if (breakAt > size / 2) end = start + breakAt + 1;
    }
    pieces.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return pieces.filter(Boolean);
}

/** The text chunks stored and embedded for one meeting. Always at least one. */
export function chunkMeeting(meeting: Omit<MeetingToIndex, "id" | "updated_at">): string[] {
  const people = meeting.participants.map((p) => p.trim()).filter(Boolean);
  const header = [
    `Meeting: ${meeting.name.trim()}`,
    `Date: ${meeting.date}`,
    `Participants: ${people.length > 0 ? people.join(", ") : "none listed"}`,
  ].join("\n");
  const notes = splitText(meeting.notes);
  if (notes.length === 0) return [`${header}\nNotes: none`];
  return notes.map((piece) => `${header}\nNotes:\n${piece}`);
}

/**
 * Embeds and saves the signed-in user's meetings whose chunks are missing or out of date, newest
 * first, within `limits`. Returns how many meetings were indexed and whether none are left.
 * Throws if reading or embedding fails; meetings saved before the failure stay indexed.
 */
export async function indexStaleMeetings(
  supabase: SupabaseClient,
  { batchSize, maxRounds, budgetMs }: IndexingLimits,
): Promise<{ indexed: number; complete: boolean }> {
  const model = embeddingModelId();
  const started = Date.now();
  let indexed = 0;
  for (let round = 0; round < maxRounds && Date.now() - started < budgetMs; round++) {
    const { data: rows, error } = await supabase.rpc("meetings_to_index", { model, max_count: batchSize });
    if (error) throw error;
    // supabase-js can't tell the function's row type without generated database types.
    const data = rows as unknown as MeetingToIndex[];
    if (data.length === 0) return { indexed, complete: true };

    const chunks = data.map((meeting) => chunkMeeting(meeting));
    const { embeddings } = await embedMany({
      model: embeddingModel(),
      values: chunks.flat(),
      maxParallelCalls: 2,
    });

    let next = 0;
    for (const [i, meeting] of data.entries()) {
      const payload = chunks[i].map((content) => ({ content, embedding: embeddings[next++] }));
      // False means the meeting changed or was deleted meanwhile: the next call picks up the
      // new version, so this isn't an error.
      const { error: saveError } = await supabase.rpc("replace_meeting_documents", {
        meeting_id: meeting.id,
        meeting_updated_at: meeting.updated_at,
        model,
        chunks: payload,
      });
      if (saveError) throw saveError;
      indexed++;
    }

    // A short batch was the last of them.
    if (data.length < batchSize) return { indexed, complete: true };
  }
  return { indexed, complete: false };
}
