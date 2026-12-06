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
import { EMBEDDING_DIMENSIONS } from "./models";

/** Characters of notes per chunk, and how many the next chunk repeats for context. */
const CHUNK_SIZE = 1500;
const CHUNK_OVERLAP = 200;

/**
 * Longest chunk, in characters. Same limit as the check constraint on `documents.content` in
 * supabase/migrations/20261206142524_ai_chat.sql; change both together.
 */
export const DOCUMENT_CONTENT_MAX_LENGTH = 4000;

/**
 * Most characters of participant names repeated in each chunk's header. Participants are an
 * unbounded list, so without a cap a long list alone could push a chunk over the limit.
 */
const MAX_PARTICIPANTS_LENGTH = 1000;

/** Limits for one indexStaleMeetings() call. */
export type IndexingLimits = {
  /** Meetings embedded per round (one embedding request per round). */
  batchSize: number;
  /** Most rounds. */
  maxRounds: number;
  /** No new round starts after this many milliseconds. */
  budgetMs: number;
};

/**
 * Seconds an indexing lease lasts beyond the call's time budget. The budget is only checked
 * between rounds, so this covers the last round's embedding request and saves. A call that
 * crashes holds the lease at most this long past its budget.
 */
const LEASE_MARGIN_SECONDS = 60;

/** What one indexStaleMeetings() call did. */
export type IndexingResult = {
  /** Meetings saved in this call. */
  indexed: number;
  /** True if no meeting is left with missing or stale chunks. */
  complete: boolean;
  /** True if nothing ran because another call is already indexing this user's meetings. */
  busy: boolean;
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

/** Participant names joined for a chunk header, at most MAX_PARTICIPANTS_LENGTH characters. */
function participantsLine(participants: string[]): string {
  const people = participants.map((p) => p.trim()).filter(Boolean);
  if (people.length === 0) return "none listed";
  const shown: string[] = [];
  let length = 0;
  for (const person of people) {
    const added = (shown.length > 0 ? 2 : 0) + person.length;
    if (length + added > MAX_PARTICIPANTS_LENGTH) break;
    shown.push(person);
    length += added;
  }
  if (shown.length === 0) return people.length === 1 ? "1 person" : `${people.length} people`;
  const more = people.length - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

/**
 * The text chunks stored and embedded for one meeting. Always at least one, each at most
 * DOCUMENT_CONTENT_MAX_LENGTH characters: the header is bounded (name ≤ 200 characters by the
 * database, participants capped) and each notes piece is at most CHUNK_SIZE.
 */
export function chunkMeeting(meeting: Omit<MeetingToIndex, "id" | "updated_at">): string[] {
  const header = [
    `Meeting: ${meeting.name.trim()}`,
    `Date: ${meeting.date}`,
    `Participants: ${participantsLine(meeting.participants)}`,
  ].join("\n");
  const notes = splitText(meeting.notes);
  const chunks = notes.length === 0 ? [`${header}\nNotes: none`] : notes.map((piece) => `${header}\nNotes:\n${piece}`);
  // Safety net only: by construction no chunk reaches the limit.
  return chunks.map((chunk) => chunk.slice(0, DOCUMENT_CONTENT_MAX_LENGTH));
}

/**
 * Embeds and saves the signed-in user's meetings whose chunks are missing or out of date, newest
 * first, within `limits`. Only one call per user indexes at a time: it holds the user's lease
 * (`claim_indexing_lease`), shared by every server instance, and a call that can't get it
 * returns `busy` at once, since the running call is already working through the same meetings.
 *
 * A meeting that fails to save is logged and skipped, so one bad meeting can't block the others.
 * A round in which nothing saves ends the call, so a batch that keeps failing isn't embedded
 * again and again. Throws if reading or embedding fails, or if the model returns vectors of the
 * wrong size (a configuration problem every meeting would hit); meetings saved before that stay
 * indexed.
 */
export async function indexStaleMeetings(supabase: SupabaseClient, limits: IndexingLimits): Promise<IndexingResult> {
  const holder = crypto.randomUUID();
  const { data: claimed, error } = await supabase.rpc("claim_indexing_lease", {
    holder,
    seconds: Math.ceil(limits.budgetMs / 1000) + LEASE_MARGIN_SECONDS,
  });
  if (error) throw error;
  if (claimed !== true) return { indexed: 0, complete: false, busy: true };
  try {
    return { ...(await indexRounds(supabase, limits)), busy: false };
  } finally {
    const { error: releaseError } = await supabase.rpc("release_indexing_lease", { holder });
    // Not fatal: the lease expires on its own.
    if (releaseError) console.error("Releasing the indexing lease failed", releaseError);
  }
}

async function indexRounds(
  supabase: SupabaseClient,
  { batchSize, maxRounds, budgetMs }: IndexingLimits,
): Promise<Omit<IndexingResult, "busy">> {
  const model = embeddingModelId();
  const started = Date.now();
  let indexed = 0;
  for (let round = 0; round < maxRounds && Date.now() - started < budgetMs; round++) {
    // One more than a batch, to know whether any are left after this one.
    const { data: rows, error } = await supabase.rpc("meetings_to_index", { model, max_count: batchSize + 1 });
    if (error) throw error;
    // supabase-js can't tell the function's row type without generated database types.
    const found = rows as unknown as MeetingToIndex[];
    if (found.length === 0) return { indexed, complete: true };
    const more = found.length > batchSize;
    const data = found.slice(0, batchSize);

    const chunks = data.map((meeting) => chunkMeeting(meeting));
    const { embeddings } = await embedMany({
      model: embeddingModel(),
      values: chunks.flat(),
      maxParallelCalls: 2,
    });
    const wrongSize = embeddings.find((embedding) => embedding.length !== EMBEDDING_DIMENSIONS);
    if (wrongSize) {
      throw new Error(
        `Embedding model ${model} returned ${wrongSize.length} dimensions, not ${EMBEDDING_DIMENSIONS}. ` +
          "Choose a model that supports the dimensions parameter (OPENROUTER_EMBEDDING_MODEL).",
      );
    }

    let next = 0;
    let savedThisRound = 0;
    for (const [i, meeting] of data.entries()) {
      const payload = chunks[i].map((content) => ({ content, embedding: embeddings[next++] }));
      const { data: saved, error: saveError } = await supabase.rpc("replace_meeting_documents", {
        meeting_id: meeting.id,
        meeting_updated_at: meeting.updated_at,
        model,
        chunks: payload,
      });
      if (saveError) {
        console.error("Indexing a meeting failed; skipping it", { meetingId: meeting.id, error: saveError });
        continue;
      }
      // False means the meeting changed or was deleted meanwhile: the next call picks up the
      // new version, so it's not an error, but it wasn't indexed either.
      if (saved === true) savedThisRound++;
    }
    indexed += savedThisRound;

    if (!more) return { indexed, complete: true };
    // Nothing in a full batch could be saved: stop rather than embed the same batch again.
    if (savedThisRound === 0) return { indexed, complete: false };
  }
  return { indexed, complete: false };
}
