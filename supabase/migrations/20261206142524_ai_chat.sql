-- AI assistant: meeting notes as RAG content (pgvector), and saved chat conversations.
--
-- Same rules as every other user-data table (see 20261108120000_initial_schema.sql):
--   * user_id defaults to the signed-in user and is deleted with the user,
--   * Row Level Security is enabled, with policies for `authenticated` only that compare
--     (select auth.uid()) = user_id,
--   * `anon` gets nothing; `authenticated` gets only the privileges it needs (no TRUNCATE,
--     REFERENCES, TRIGGER, or MAINTAIN: TRUNCATE ignores RLS).
-- The functions are security invoker, so RLS applies inside them too.

create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------------------
-- documents: chunks of meeting text with their embeddings (the RAG content)
-- ---------------------------------------------------------------------------

-- Written by the server (lib/ai/indexing.ts) as the signed-in user. A meeting's chunks are
-- replaced as a whole when the meeting changes (replace_meeting_documents) and deleted with it.
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  meeting_id uuid not null references public.meetings (id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0),
  content text not null check (char_length(content) between 1 and 4000),
  -- openai/text-embedding-3-small.
  embedding extensions.vector(1536) not null,
  -- The meeting's updated_at when this chunk was made: if it differs, the chunk is out of date.
  meeting_updated_at timestamptz not null,
  created_at timestamptz not null default now(),
  -- Also serves lookups by meeting_id (the foreign key, cascades, staleness checks).
  unique (meeting_id, chunk_index)
);

comment on table public.documents is
  'Chunks of each meeting (name, date, participants, notes) with embeddings for semantic search. Each row belongs to one user (user_id).';

-- Serves the user_id RLS filter. No vector (HNSW/IVFFlat) index on purpose: an approximate
-- index finds the nearest chunks across all users first and RLS removes other users' rows
-- afterwards, which can leave a user with few or no results. Each user's chunks are scanned
-- exactly instead, which is fast for one person's meetings.
create index documents_user_id_idx on public.documents (user_id);

alter table public.documents enable row level security;

create policy "Users read own documents" on public.documents
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- The meeting must be the user's own too, so chunks can't be attached to someone else's meeting.
create policy "Users insert own documents" on public.documents
  for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.meetings m
      where m.id = meeting_id and m.user_id = (select auth.uid())
    )
  );

create policy "Users delete own documents" on public.documents
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- No update policy on purpose: chunks are only replaced (deleted and inserted), never changed.

-- ---------------------------------------------------------------------------
-- conversations and messages: saved chats with the assistant
-- ---------------------------------------------------------------------------

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  created_at timestamptz not null default now(),
  -- Set by trigger, also when a message is added, so the newest chat lists first.
  updated_at timestamptz not null default now()
);

comment on table public.conversations is 'Chats with the AI assistant. Each row belongs to one user (user_id).';

-- Serves the conversation list (own chats, most recently active first) and the RLS filter.
create index conversations_user_id_updated_at_idx on public.conversations (user_id, updated_at desc);

create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

alter table public.conversations enable row level security;

create policy "Users read own conversations" on public.conversations
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users insert own conversations" on public.conversations
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users update own conversations" on public.conversations
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users delete own conversations" on public.conversations
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Messages are stored in the AI SDK's UIMessage shape (id, role, parts, metadata), so a saved
-- chat loads back into the chat UI as it was, including the assistant's tool calls.
create table public.messages (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  -- The AI SDK's message ID (a random string, not a UUID).
  id text not null check (char_length(id) between 1 and 100),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  parts jsonb not null check (jsonb_typeof(parts) = 'array' and octet_length(parts::text) <= 500000),
  -- Assistant replies: model, token usage, and cost (see lib/ai/messages.ts).
  metadata jsonb,
  created_at timestamptz not null default now(),
  primary key (conversation_id, id)
);

comment on table public.messages is 'Messages in a chat with the AI assistant, in UIMessage form. Each row belongs to one user (user_id).';

-- Loads a chat's messages in order (also covers the conversation_id foreign key).
create index messages_conversation_id_created_at_idx on public.messages (conversation_id, created_at);
-- Serves the user_id RLS filter.
create index messages_user_id_idx on public.messages (user_id);

alter table public.messages enable row level security;

create policy "Users read own messages" on public.messages
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- The conversation must be the user's own too, so messages can't be added to someone else's chat.
create policy "Users insert own messages" on public.messages
  for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid())
    )
  );

create policy "Users delete own messages" on public.messages
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- No update policy on purpose: messages are never edited.

-- Adding a message moves its conversation to the top of the list.
create function public.touch_conversation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.conversations set updated_at = now() where id = new.conversation_id;
  return new;
end;
$$;

create trigger messages_touch_conversation
  after insert on public.messages
  for each row execute function public.touch_conversation();

-- ---------------------------------------------------------------------------
-- Privileges: signed-in users only; RLS limits them to their own rows.
-- ---------------------------------------------------------------------------

revoke all on public.documents, public.conversations, public.messages from anon, authenticated;
grant select, insert, delete on public.documents to authenticated;
grant select, insert, update, delete on public.conversations to authenticated;
grant select, insert, delete on public.messages to authenticated;

revoke execute on function public.touch_conversation() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- The signed-in user's meetings that have no up-to-date chunks yet (new, or changed since they
-- were indexed), newest first. Every indexed meeting has at least one chunk, so "no chunk with
-- the meeting's current updated_at" means it needs (re)indexing.
create function public.meetings_to_index(max_count integer default 100)
returns table (id uuid, name text, date date, participants text[], notes text, updated_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.id, m.name, m.date, m.participants, m.notes, m.updated_at
  from public.meetings m
  where m.user_id = (select auth.uid())
    and not exists (
      select 1 from public.documents d
      where d.meeting_id = m.id and d.meeting_updated_at = m.updated_at
    )
  order by m.date desc, m.created_at desc, m.id
  limit least(greatest(coalesce(max_count, 100), 1), 500);
$$;

comment on function public.meetings_to_index(integer) is
  'The signed-in user''s meetings whose chunks are missing or out of date, newest first.';

-- Replaces a meeting's chunks in one transaction. `chunks` is a JSON array of
-- {content, embedding} in order. Saves nothing and returns false if the meeting isn't visible
-- (another user's, or deleted) or changed after it was read (its updated_at no longer matches),
-- so an older version never overwrites a newer one. Locking the meeting row also keeps two
-- indexers of the same meeting from running at once.
create function public.replace_meeting_documents(
  meeting_id uuid,
  meeting_updated_at timestamptz,
  chunks jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1
  from public.meetings m
  where m.id = replace_meeting_documents.meeting_id
    and m.updated_at = replace_meeting_documents.meeting_updated_at
  for update;
  if not found then
    return false;
  end if;

  delete from public.documents d where d.meeting_id = replace_meeting_documents.meeting_id;

  insert into public.documents (meeting_id, chunk_index, content, embedding, meeting_updated_at)
  select
    replace_meeting_documents.meeting_id,
    (c.ordinality - 1)::integer,
    c.value ->> 'content',
    (c.value -> 'embedding')::text::extensions.vector,
    replace_meeting_documents.meeting_updated_at
  from jsonb_array_elements(chunks) with ordinality as c(value, ordinality);

  return true;
end;
$$;

comment on function public.replace_meeting_documents(uuid, timestamptz, jsonb) is
  'Replaces a meeting''s chunks if the meeting is unchanged since it was read; returns whether it did.';

-- Semantic search over the signed-in user's chunks: the closest `match_count` chunks to the
-- query embedding (cosine distance), with the meeting's current name, date, participants, and
-- tags. Optional filters (null = no filter): a date range, a participant (whole name, ignoring
-- case and surrounding spaces), and tag names (any of them, ignoring case).
create function public.match_documents(
  query_embedding extensions.vector(1536),
  match_count integer default 8,
  date_from date default null,
  date_to date default null,
  participant text default null,
  tag_names text[] default null
)
returns table (
  meeting_id uuid,
  name text,
  date date,
  participants text[],
  tags text[],
  content text,
  similarity double precision
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    m.id,
    m.name,
    m.date,
    m.participants,
    coalesce(
      (
        select array_agg(t.name order by lower(t.name))
        from public.meeting_tags mt
        join public.tags t on t.id = mt.tag_id
        where mt.meeting_id = m.id
      ),
      '{}'
    ),
    d.content,
    1 - (d.embedding operator(extensions.<=>) query_embedding)
  from public.documents d
  join public.meetings m on m.id = d.meeting_id
  where d.user_id = (select auth.uid())
    and (date_from is null or m.date >= date_from)
    and (date_to is null or m.date <= date_to)
    and (
      coalesce(btrim(participant), '') = ''
      or exists (
        select 1 from unnest(m.participants) as p(name)
        where lower(btrim(p.name)) = lower(btrim(participant))
      )
    )
    and (
      coalesce(cardinality(tag_names), 0) = 0
      or exists (
        select 1
        from public.meeting_tags mt
        join public.tags t on t.id = mt.tag_id
        where mt.meeting_id = m.id
          and lower(t.name) in (select lower(btrim(n)) from unnest(tag_names) as n)
      )
    )
  order by d.embedding operator(extensions.<=>) query_embedding
  limit least(greatest(coalesce(match_count, 8), 1), 20);
$$;

comment on function public.match_documents(extensions.vector, integer, date, date, text, text[]) is
  'Semantic search over the signed-in user''s meeting chunks, with optional date, participant, and tag filters.';

revoke execute on function public.meetings_to_index(integer) from public, anon;
revoke execute on function public.replace_meeting_documents(uuid, timestamptz, jsonb) from public, anon;
revoke execute on function public.match_documents(extensions.vector, integer, date, date, text, text[]) from public, anon;
grant execute on function public.meetings_to_index(integer) to authenticated;
grant execute on function public.replace_meeting_documents(uuid, timestamptz, jsonb) to authenticated;
grant execute on function public.match_documents(extensions.vector, integer, date, date, text, text[]) to authenticated;
