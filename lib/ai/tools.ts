import "server-only";

// The assistant's tools (agentic RAG): the model decides whether to call them, which one, with
// what query and filters, and whether to search again with a different query when results are
// poor. Each tool runs on the server with the signed-in user's Supabase client, so RLS limits
// every result to their own meetings: there's no way to ask for another user's data.

import type { SupabaseClient } from "@supabase/supabase-js";
import { embed, tool } from "ai";
import { z } from "zod";
import { embeddingModel, embeddingModelId } from "./env";

/**
 * A calendar date as YYYY-MM-DD that exists (no 2026-13-45), so a bad date from the model or the
 * browser is rejected here instead of failing in Postgres. Also used by the chat route.
 */
export const isoDate = z.iso.date().describe("A date as YYYY-MM-DD");

type MatchRow = {
  meeting_id: string;
  name: string;
  date: string;
  participants: string[];
  tags: string[];
  content: string;
  similarity: number;
};

/**
 * The tag IDs for these names (ignoring case), and the names that matched no tag. The tags query
 * goes through RLS, so only the user's own tags can match.
 */
async function resolveTags(supabase: SupabaseClient, names: string[]) {
  const wanted = new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean));
  const { data, error } = await supabase.from("tags").select("id, name").returns<{ id: string; name: string }[]>();
  if (error) throw error;
  const found = data.filter((t) => wanted.has(t.name.toLowerCase()));
  const foundNames = new Set(found.map((t) => t.name.toLowerCase()));
  return {
    ids: found.map((t) => t.id),
    unknown: [...wanted].filter((n) => !foundNames.has(n)),
  };
}

export function createTools(supabase: SupabaseClient) {
  return {
    search_notes: tool({
      description:
        "Semantic search over the user's meeting notes. Finds the passages closest in meaning to the query, " +
        "even without matching words. Use it for questions about what was discussed, decided, promised, or " +
        "mentioned. Write the query as a short description of the information wanted, not the user's whole " +
        "question. If results look off-topic, search again with different wording or filters.",
      inputSchema: z.object({
        query: z.string().min(1).max(500).describe("What to look for, e.g. 'pricing agreed for the renewal'"),
        date_from: isoDate.optional().describe("Only meetings on or after this date (YYYY-MM-DD)"),
        date_to: isoDate.optional().describe("Only meetings on or before this date (YYYY-MM-DD)"),
        participant: z.string().max(200).optional().describe("Only meetings with this participant (full name as logged)"),
        tags: z.array(z.string().max(40)).max(10).optional().describe("Only meetings with any of these tag names"),
        limit: z.number().int().min(1).max(20).optional().describe("How many passages to return (default 8)"),
      }),
      execute: async ({ query, date_from, date_to, participant, tags, limit }) => {
        const { embedding } = await embed({ model: embeddingModel(), value: query });
        const { data: rows, error } = await supabase.rpc("match_documents", {
            query_embedding: JSON.stringify(embedding),
            // Only chunks embedded by the same model are comparable.
            model: embeddingModelId(),
            match_count: limit ?? 8,
            date_from: date_from ?? null,
            date_to: date_to ?? null,
            participant: participant ?? null,
            tag_names: tags && tags.length > 0 ? tags : null,
          });
        if (error) throw error;
        // supabase-js can't tell the function's row type without generated database types.
        const data = rows as unknown as MatchRow[];
        return {
          results: data.map((row) => ({
            meetingId: row.meeting_id,
            meeting: row.name,
            date: row.date,
            participants: row.participants,
            tags: row.tags,
            similarity: Math.round(row.similarity * 100) / 100,
            passage: row.content,
          })),
        };
      },
    }),

    find_meetings: tool({
      description:
        "Lists the user's meetings matching exact filters (text contained in name/notes/participants/tags, " +
        "participants, tags, date range), newest first, with the total count. Use it for counting and listing " +
        "('how many meetings with Anna in October?', 'my last meeting tagged Sales'), not for questions about content.",
      inputSchema: z.object({
        text: z.string().max(200).optional().describe("Case-insensitive substring to match"),
        participants: z.array(z.string().max(200)).max(10).optional().describe("Participant names (whole names)"),
        participants_match_all: z.boolean().optional().describe("Require all participants instead of any"),
        tags: z.array(z.string().max(40)).max(10).optional().describe("Tag names"),
        tags_match_all: z.boolean().optional().describe("Require all tags instead of any"),
        date_from: isoDate.optional(),
        date_to: isoDate.optional(),
        limit: z.number().int().min(1).max(50).optional().describe("How many meetings to list (default 20)"),
      }),
      execute: async (input) => {
        let tagIds: string[] | null = null;
        let unknownTags: string[] = [];
        if (input.tags && input.tags.length > 0) {
          const resolved = await resolveTags(supabase, input.tags);
          unknownTags = resolved.unknown;
          // No meeting has a tag that doesn't exist, so nothing can match when every tag is
          // unknown, or when all tags are required and any is unknown. (Dropping the unknown
          // names there would widen "A and B" to "A"; an empty filter would match everything.)
          if (resolved.ids.length === 0 || (input.tags_match_all && unknownTags.length > 0)) {
            return { total: 0, meetings: [], unknownTags };
          }
          tagIds = resolved.ids;
        }
        const { data: rows, error, count } = await supabase
          .rpc(
            "search_meetings",
            {
              search: input.text ?? null,
              tag_ids: tagIds,
              tags_match_all: input.tags_match_all ?? false,
              participants: input.participants && input.participants.length > 0 ? input.participants : null,
              participants_match_all: input.participants_match_all ?? false,
              date_from: input.date_from ?? null,
              date_to: input.date_to ?? null,
            },
            { count: "exact" },
          )
          .select("id, name, date, participants, created_at")
          .order("date", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(input.limit ?? 20);
        if (error) throw error;
        const data = rows as unknown as { id: string; name: string; date: string; participants: string[] }[];
        return {
          total: count ?? data.length,
          meetings: data.map(({ id, name, date, participants }) => ({ meetingId: id, name, date, participants })),
          ...(unknownTags.length > 0 ? { unknownTags } : {}),
        };
      },
    }),

    get_meeting: tool({
      description:
        "Reads one meeting in full (all notes, participants, tags) by its meetingId from another tool's results. " +
        "Use it when a passage is cut off or you need the whole meeting to answer.",
      inputSchema: z.object({
        meeting_id: z.string().uuid().describe("The meetingId"),
      }),
      execute: async ({ meeting_id }) => {
        const { data, error } = await supabase
          .from("meetings")
          .select("id, name, date, participants, notes, meeting_tags(tags(name))")
          .eq("id", meeting_id)
          .maybeSingle<{
            id: string;
            name: string;
            date: string;
            participants: string[];
            notes: string;
            meeting_tags: { tags: { name: string } | null }[];
          }>();
        if (error) throw error;
        if (!data) return { found: false };
        return {
          found: true,
          meetingId: data.id,
          name: data.name,
          date: data.date,
          participants: data.participants,
          tags: data.meeting_tags.flatMap((link) => (link.tags ? [link.tags.name] : [])),
          notes: data.notes,
        };
      },
    }),

    list_tags_and_people: tool({
      description:
        "Lists the user's tag names and the people they meet, each with a meeting count. Use it to find the " +
        "exact spelling of a name or tag before filtering, or to answer 'who do I meet most?'.",
      inputSchema: z.object({}),
      execute: async () => {
        const [tags, people] = await Promise.all([
          supabase
            .from("tags")
            .select("name, meeting_tags(count)")
            .returns<{ name: string; meeting_tags: { count: number }[] }[]>(),
          supabase.rpc("meeting_participants"),
        ]);
        if (tags.error) throw tags.error;
        if (people.error) throw people.error;
        return {
          tags: tags.data.map((t) => ({ name: t.name, meetings: t.meeting_tags[0]?.count ?? 0 })),
          people: [...(people.data as unknown as { name: string; meetings: number }[])]
            .sort((a, b) => b.meetings - a.meetings)
            .slice(0, 200),
        };
      },
    }),
  };
}

export type ChatTools = ReturnType<typeof createTools>;
