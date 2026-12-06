-- Record which embedding model made each chunk, so the embedding model can be changed
-- (OPENROUTER_EMBEDDING_MODEL, e.g. a free model instead of openai/text-embedding-3-small).
-- Vectors from different models can't be compared, so:
--   * a chunk made by another model counts as stale and is re-embedded (meetings_to_index),
--   * search only compares chunks made by the model that embedded the query (match_documents).
-- All models are asked for 1536 dimensions, so the column type stays vector(1536).
--
-- The three functions get a new parameter, so they're dropped and recreated (with the same
-- security invoker setting and grants as in 20261206142524_ai_chat.sql).

alter table public.documents
  add column embedding_model text not null default 'openai/text-embedding-3-small'
    check (char_length(embedding_model) between 1 and 200);
-- Rows written from now on always name their model.
alter table public.documents alter column embedding_model drop default;

comment on column public.documents.embedding_model is
  'OpenRouter slug of the model that made the embedding. Chunks from another model than the current one are stale.';

drop function public.meetings_to_index(integer);
drop function public.replace_meeting_documents(uuid, timestamptz, jsonb);
drop function public.match_documents(extensions.vector, integer, date, date, text, text[]);

-- The signed-in user's meetings without up-to-date chunks from `model`: new, changed since
-- they were indexed, or indexed with another model. Newest first.
create function public.meetings_to_index(model text, max_count integer default 100)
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
      where d.meeting_id = m.id
        and d.meeting_updated_at = m.updated_at
        and d.embedding_model = meetings_to_index.model
    )
  order by m.date desc, m.created_at desc, m.id
  limit least(greatest(coalesce(max_count, 100), 1), 500);
$$;

comment on function public.meetings_to_index(text, integer) is
  'The signed-in user''s meetings whose chunks are missing, out of date, or from another embedding model, newest first.';

-- Replaces a meeting's chunks in one transaction, as before, now recording the model.
create function public.replace_meeting_documents(
  meeting_id uuid,
  meeting_updated_at timestamptz,
  model text,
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

  insert into public.documents (meeting_id, chunk_index, content, embedding, meeting_updated_at, embedding_model)
  select
    replace_meeting_documents.meeting_id,
    (c.ordinality - 1)::integer,
    c.value ->> 'content',
    (c.value -> 'embedding')::text::extensions.vector,
    replace_meeting_documents.meeting_updated_at,
    replace_meeting_documents.model
  from jsonb_array_elements(chunks) with ordinality as c(value, ordinality);

  return true;
end;
$$;

comment on function public.replace_meeting_documents(uuid, timestamptz, text, jsonb) is
  'Replaces a meeting''s chunks (made by `model`) if the meeting is unchanged since it was read; returns whether it did.';

-- Semantic search, as before, over chunks made by `model` (the model that embedded the query).
create function public.match_documents(
  query_embedding extensions.vector(1536),
  model text,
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
    and d.embedding_model = match_documents.model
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

comment on function public.match_documents(extensions.vector, text, integer, date, date, text, text[]) is
  'Semantic search over the signed-in user''s meeting chunks made by `model`, with optional date, participant, and tag filters.';

revoke execute on function public.meetings_to_index(text, integer) from public, anon;
revoke execute on function public.replace_meeting_documents(uuid, timestamptz, text, jsonb) from public, anon;
revoke execute on function public.match_documents(extensions.vector, text, integer, date, date, text, text[]) from public, anon;
grant execute on function public.meetings_to_index(text, integer) to authenticated;
grant execute on function public.replace_meeting_documents(uuid, timestamptz, text, jsonb) to authenticated;
grant execute on function public.match_documents(extensions.vector, text, integer, date, date, text, text[]) to authenticated;
