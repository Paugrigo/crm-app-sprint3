<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# CRM App

A simple CRM for logging meetings. Each meeting has a **name**, a **date**, one or more **participants**, free-form **notes**, and zero or more **tags** (picked from the user's own tags).

Data lives in Supabase (email/password accounts, a server-protected private area, Row Level Security on every table). **The AI feature is "Ask your meetings":** an assistant at `/chat` that answers questions about the user's own meetings ("What did we agree with Anna about pricing?", "Who have I met most this year?") with agentic RAG over their meeting notes, cites the meetings it used as links, and saves every conversation per user. It's for someone who logs many meetings and needs to find what was said or decided without scrolling through notes.

## Current sprint: AI assistant

Done when all of these hold (locally with `npm run dev`; deployment is an optional extra):

1. **Supabase auth still in place.** Sign-up, sign-in, and sign-out work. A signed-out visitor can't view, create, edit, or delete any data, even through a direct URL (pages redirect to `/sign-in`; `/api/chat` answers 401).
2. **The AI call runs on the server only.** The browser sends the question to `/api/chat`; the server calls OpenRouter and streams the answer back. The OpenRouter key never reaches the browser.
3. **User data is saved in Supabase with RLS.** Conversations, messages (with model, tokens, and cost), and the RAG chunks (`documents`) each have a `user_id`, RLS enabled, and owner-scoped policies.
4. **Secrets stay private.** `OPENROUTER_API_KEY` is only in `.env.local` (gitignored) or the host's environment settings, never `NEXT_PUBLIC_`, and only read in `server-only` modules.
5. **ai-code-reviewer** runs on at least one pull request before merging, and its report is recorded (in the PR).
6. **This file** keeps the Next.js block at the top and describes the app and its AI feature.

Optional extras in scope: model display and token/cost per reply (done), Playwright tests (AI reply, signed-out redirect, cross-user privacy), and a Vercel deployment. The assistant uses agentic RAG as its core design, but the optional classic/agentic RAG tasks aren't being claimed (they require `openai/text-embedding-3-small`; the app uses a free embedding model). Each optional task goes on its own feature branch and is merged through a PR.

## Previous sprint (Supabase move): acceptance criteria that must keep holding

1. **Email/password auth.**
   - A sign-in page (`/sign-in`) with email and password.
   - A sign-up page (`/sign-up`) so test accounts can be created from the app (accounts made in the Supabase dashboard's Authentication tab must also work).
   - A sign-out button visible on every page of the private area (in the sidebar).
2. **The private area is protected on the server.**
   - Every page except `/sign-in` and `/sign-up` is private. A signed-out visitor who opens any private page is redirected to `/sign-in` **by the server, before the page loads**. Hiding content in the browser is not enough.
   - Test: sign out, then open a private page directly by its address (e.g. `/`, `/tags`, `/meetings/<id>`). It must redirect to `/sign-in`.
   - Signed-in visitors who open `/sign-in` or `/sign-up` go to `/`.
3. **Every item belongs to a user, and users see only their own.**
   - Every table that holds user data (meetings, tags, the meeting–tag link, settings) has a `user_id` and **Row Level Security turned on**, with policies that let each user select, insert, update, and delete only their own rows. This must hold even when the database is queried outside the app (e.g. directly with the anon key).
   - **No user data in `localStorage` or `sessionStorage`.** Everything is stored in Supabase.
4. **Create, edit, and delete work and persist.** Meetings (the main item) and tags can be created, edited, and deleted; changes are stored in Supabase and are still there after a page reload.

The existing features below must keep working on top of Supabase.

## Existing features (keep working)

- `/`: meeting log, newest first, 100 per page with Newer/Older page controls below the list (one request per page; the header shows the total from the database; a page past the end says so and links to the last page); each item links to its meeting page; trash button deletes (with confirmation).
- Search and filters on `/`: a search box plus a row of filter dropdowns (Tags, Date, People, Clear all), all applied **in the database** (only matching rows are downloaded). Text: case-insensitive substring match on name, notes, participants, and tag names (Enter searches at once, Escape clears, 250 ms debounce). Tags and People: multi-select with an Any/All switch. Date: This month, This year, Upcoming, Past only, or a custom from/to range (presets resolve in the visitor's local calendar at query time). Everything lives in the URL (`q`, repeated `tag`/`person`, `tags=all`, `people=all`, `date` or `from`/`to`, `page`; see `lib/meeting-filters.ts`), written with `history.replaceState`. Old results stay visible, dimmed, while new ones load (`useDeferredValue`); changing the search or a filter goes back to page 1. No matches shows a readable message with a clear button.
- `/meetings/new`: form to log a meeting (name, date, participants, notes, tag chips); saving opens the new meeting's page.
- `/meetings/[id]`: one page per meeting (tab title = meeting name); Edit swaps in the prefilled form (Save changes / Cancel); delete returns to `/`. Unknown or other users' IDs show "Meeting not found".
- `/tags`: create tags (names unique per user, ignoring case), list sorted by name with meeting counts, rename in place (Enter saves, Escape cancels), delete (removes the tag from its meetings, keeps the meetings).
- `/statistics`: overview cards, meetings per month (12 months), most-met and not-met-lately people, meetings by tag and weekday. Only meetings dated up to today count. Plain CSS bars, no chart library.
- `/chat`: the AI assistant's saved chats (newest activity first, delete with confirmation) and a New chat button; `/chat/[id]`: one conversation, streamed replies, suggested questions when empty, a "Searched notes for …" line per tool call, and the model name, tokens, and cost under each reply. See [AI assistant](#ai-assistant).
- `/settings`: Light / Dark / System theme (saved per user); backup export/import as JSON (import merges into the signed-in user's data).
- Sidebar on every private page: Log a meeting button, All meetings, Tags, Assistant, Statistics, 8 most recent meetings, Settings, and (new) the signed-in email and Sign out. Collapses to a top bar on phones.
- **No blank screens:** empty states and not-found states always show a readable message; not-found states link back to `/`.

Out of scope this sprint: password reset, OAuth providers, deployment.

## Stack

- Next.js 16 (App Router, Cache Components)
- React 19, TypeScript, Tailwind CSS v4
- Supabase (Postgres, Auth) via `@supabase/supabase-js` and `@supabase/ssr` (cookie-based sessions for the App Router)
- Supabase pgvector for the RAG content (`extensions.vector`)
- AI SDK 7 (`ai`, `@ai-sdk/react`) with `@openrouter/ai-sdk-provider` for OpenRouter, and `zod` for tool input schemas. Read the installed docs in `node_modules/ai/docs/` (v7 APIs differ from older versions: `toUIMessageStream`, `isStepCount`, `onEnd`); Node.js 22+ is required.

## Constraints

- **Never commit on your own.** Only commit (and push or open a PR) when the user explicitly asks. Approving a plan that mentions committing doesn't count. When work is done, leave the changes uncommitted and say they're ready to commit.
- **No new libraries without asking first** (runtime or dev). Propose the library and the reason, then wait for approval. `@supabase/supabase-js` and `@supabase/ssr` are the planned additions for this sprint; still confirm with the user before installing them.
- **No API routes for data access.** Read and write through the Supabase client (Server Components, Server Actions, or Client Components), relying on RLS for access control. **One agreed exception:** `app/api/chat/route.ts`, the AI call, because Server Actions can't stream a reply. It authenticates with the session cookie and uses only the signed-in user's Supabase client (RLS), never a privileged one. Don't add other Route Handlers for data.
- **Secrets stay out of git.** Supabase URL and publishable key go in `.env.local` (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`); `.env*` is already gitignored. Commit a `.env.example` with empty values. Never use the service role key in the app. `OPENROUTER_API_KEY` (and optional `OPENROUTER_CHAT_MODEL`, `OPENROUTER_EMBEDDING_MODEL`) are server-only: no `NEXT_PUBLIC_` prefix, read only in `lib/ai/env.ts` (`import "server-only"`).

## Auth

- `@supabase/ssr` helpers in `lib/supabase/`: `client.ts` (browser client), `server.ts` (`createClient()` for Server Components/Actions/Route Handlers, plus `getCurrentUser()`), `proxy.ts` (`updateSession()`).
- **Proxy** (`proxy.ts`, Next.js 16's replacement for `middleware.ts`) runs before every request except static assets: refreshes the session cookies, redirects signed-out visitors on any non-public path to `/sign-in?next=<path>` (HTTP 307; paths under `/api` get a 401 JSON answer instead), and sends signed-in visitors from `/sign-in`/`/sign-up` to `/`. Public paths: `/sign-in`, `/sign-up`, `/auth/confirm`. The matcher skips only `_next/static`, `_next/image`, and image files at the top level (where `public/` is served); deeper paths ending in `.png` etc. (e.g. `/meetings/x.png`) still go through the proxy.
- The `next` parameter is resolved with `new URL()` and used as the full URL (`url.href`) only if it stays on this origin. Never return just the path: `/.//evil.example` resolves to the path `//evil.example`, which the browser reads as another site.
- Sign-up gives the same "check your email" answer whether or not the email already has an account (no account discovery). With confirmation off Supabase itself reports `user_already_exists`, which can't be hidden.
- **Security headers** are set in `next.config.ts` `headers()`: a Content-Security-Policy (`connect-src` limited to this site and `NEXT_PUBLIC_SUPABASE_URL`, `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`. Scripts are allowed with `'unsafe-inline'`, not nonces: nonces force every page to render per request, which conflicts with Cache Components, and Next.js's own per-page inline scripts can't be allowed by hash. A new external service the browser talks to must be added to `connect-src`.
- **Second check:** `app/(private)/layout.tsx` verifies the user on the server (`getCurrentUser()`) and redirects if there is none. Keep both.
- On the server, verify with `getClaims()` (or `getUser()`), never `getSession()`.
- Sign in, sign up, and sign out are Server Actions (`lib/auth-actions.ts`) returning readable errors. After success the client does a **full page load** (`window.location.assign`), not `router.push`: it clears the in-memory data stores and the pages Next.js keeps alive, so one user's data can't flash for the next. Sign-out uses `scope: "local"` (only this browser) and reports failure instead of redirecting.
- Email confirmation is **on** in the project: sign-up shows "check your email", and the email link lands on `app/auth/confirm/route.ts`, which exchanges it for a session. The link must be opened in the same browser. Supabase's built-in email sender is rate-limited (a few emails per hour); for testing, create users in the dashboard (Authentication → Add user, with Auto Confirm) or turn confirmation off.

## Data model (Supabase)

Schema changes live as SQL migrations in `supabase/migrations/` (timestamped files) so the database can be recreated; the schema is in `20261108120000_initial_schema.sql`. Never edit an applied migration; add a new one. Every user-data table has a `user_id` (defaults to `auth.uid()`, cascades when the user is deleted), RLS **enabled**, and policies for the `authenticated` role only, comparing `(select auth.uid()) = user_id`. The `anon` role has no table privileges; `authenticated` has only select/insert/update/delete (TRUNCATE, REFERENCES, TRIGGER revoked in `20261108144351_revoke_unused_table_privileges.sql`, since TRUNCATE ignores RLS; MAINTAIN, which Postgres 17 adds, revoked in `20261108161220_revoke_maintain_privilege.sql`). New tables get Supabase's default grants again, so revoke these on them too.

- `meetings`: `id`, `user_id`, `name` (1–200 chars after trimming), `date`, `participants text[]`, `notes` (at most 20,000 chars), `created_at`, `updated_at` (set by trigger). Indexed on `(user_id, date desc, created_at desc)`.
- `tags`: `id`, `user_id`, `name` (1–40 chars after trimming); unique per user ignoring case (unique index on `(user_id, lower(name))`, so a duplicate insert fails with Postgres error `23505`).
- `meeting_tags`: `meeting_id`, `tag_id` (both `on delete cascade`, so deleting a tag takes it off meetings), `user_id`; primary key `(meeting_id, tag_id)`. The insert policy also requires the meeting and the tag to be the user's own. No update policy or grant: links are only inserted (`on conflict do nothing` is fine, it needs no update) and deleted, never updated.
- `search_meetings(search, tag_ids, tags_match_all, participants, participants_match_all, date_from, date_to)`: SQL function (`security invoker`, so RLS applies) returning `setof meetings`; every parameter is optional (null = no filter) and all given conditions must hold. LIKE wildcards in the search text are escaped; participant names compare case-insensitively as whole names, ignoring surrounding spaces; a null `*_match_all` means any. (Hardened in `20261108153802_search_meetings_hardening.sql`.) Execute granted to `authenticated` only. Called with `supabase.rpc(...).select(...)` (select `created_at` too: PostgREST only orders a function's results by selected columns).
- `save_meeting(meeting_id, name, date, participants, notes, tag_ids)` (`20261114193025_atomic_writes.sql`): PL/pgSQL function, `security invoker`, returns the meeting ID. `meeting_id` null creates, otherwise updates (raises `P0002` "Meeting not found" if no visible row matched); then sets the meeting's tags to exactly `tag_ids`. One call is one transaction, so a failure saves nothing. Tag IDs that aren't the user's own tags are skipped (joined through `tags`, which RLS limits). `on conflict` names `meeting_tags_pkey` because a column named like a PL/pgSQL parameter is ambiguous.
- `import_backup(changed_tags, changed_meetings, tag_merges)` (same migration): writes a backup import in one transaction. Takes JSON arrays of only the changes worked out by `mergeBackup()`: tags to upsert, meetings to upsert with their `tag_ids`, and `{from, to}` tag merges (links move from `from` to `to` on every meeting, then `from` is deleted).
- `meeting_participants()` (`20261114200228_meeting_participants.sql`): SQL function, `security invoker`, returns `(name, meetings)` for every participant in the user's meetings, grouped by `lower(btrim(name))`, showing the spelling from the newest meeting. Feeds the People filter.
- These functions: execute revoked from `public`/`anon`, granted to `authenticated` only. Every multi-step write goes into a function like these rather than several requests from the browser.
- `user_settings`: `user_id` (primary key), `theme` (`light` / `dark` / `system`, default `system`). A missing row means defaults.
- AI tables (`20261206142524_ai_chat.sql`; same RLS, grants, and revokes as above):
  - `documents`: the RAG content. `id`, `user_id`, `meeting_id` (`on delete cascade`), `chunk_index`, `content` (≤ 4,000 chars), `embedding vector(1536)`, `embedding_model` (the OpenRouter slug that made it; added in `20261206145144_embedding_model.sql`), `meeting_updated_at` (the meeting's `updated_at` when embedded). A chunk is stale when either differs from the meeting's `updated_at` / the current embedding model. Unique `(meeting_id, chunk_index)`. Insert policy also requires the meeting to be the user's own; no update policy (chunks are replaced, never edited). **No HNSW/IVFFlat index on purpose:** an approximate index picks the nearest chunks across all users before RLS filters, which can leave a user with no results; one user's chunks are scanned exactly via the `user_id` index.
  - `conversations`: `id`, `user_id`, `title` (1–200 chars; the first question, shortened), `created_at`, `updated_at` (trigger; also bumped by `touch_conversation()` when a message is added).
  - `messages`: AI SDK `UIMessage`s. `conversation_id` (`on delete cascade`), `id` (the SDK's string ID), `user_id`, `role` (`user`/`assistant`), `parts jsonb`, `metadata jsonb` (`ChatMessageMetadata`: model, tokens, cost), `created_at`; primary key `(conversation_id, id)`. Insert policy also requires the conversation to be the user's own; no update policy.
  - `meetings_to_index(model, max_count)`: the user's meetings with missing or stale chunks (including chunks from another model). `replace_meeting_documents(meeting_id, meeting_updated_at, model, chunks)`: replaces a meeting's chunks in one transaction, locking the meeting row, and does nothing (returns false) if the meeting changed since it was read. `match_documents(query_embedding, model, match_count, date_from, date_to, participant, tag_names)`: cosine-similarity search over the user's chunks made by `model` (vectors from different models aren't comparable), with the meeting's live name, date, participants, and tags. All `security invoker`, execute for `authenticated` only.
  - `indexing_leases` (`20261206163917_indexing_lease.sql`; same RLS, grants, and revokes): one row per user, `holder` (a random token from the job) and `expires_at`. `claim_indexing_lease(holder, seconds)` takes the lease if no unexpired one exists (returns whether it did); `release_indexing_lease(holder)` deletes it only if `holder` still holds it. An expired lease can be taken over, so a crashed job can't block indexing.

Never rely on app-side filtering for privacy; RLS is the guarantee.

The length limits are mirrored in the app as `MEETING_NAME_MAX_LENGTH` / `MEETING_NOTES_MAX_LENGTH` (`lib/meetings.ts`) and `TAG_NAME_MAX_LENGTH` (`lib/tags.ts`); a migration that changes a check constraint must update them too. Forms check names on save (after trimming, like the database) instead of with `maxLength`, which would silently cut off pasted text. Backup import (`toMeeting()`, `toTag()`, `fromBackup()`) skips entries the database would reject (blank or too-long names, too-long notes, invalid dates) and the import confirmation says how many were skipped.

### Reading and writing data in the app

- Data is read and written from Client Components with the browser Supabase client, as the signed-in user, so RLS applies. Each table has a module with its CRUD functions: `lib/meetings.ts` (`useMeeting`, `useRecentMeetings`, `useMeetingCount`, `useMeetingPage`, `useStatisticsMeetings`, `useParticipants`, `fetchAllMeetings`, `fetchMeetingsByIds`, `createMeeting`, `updateMeeting`, `deleteMeeting`), `lib/tags.ts` (`useTags`, `useTagMeetingCounts`, `createTag`, `renameTag`, `deleteTag`), `lib/theme.ts` (`useThemePreference`, `saveThemePreference`), `lib/backup.ts` (`planImport`, `saveImport`). Creating or updating a meeting (`save_meeting`) and importing (`import_backup`) are single RPC calls. Don't query Supabase from components directly.
- Chats: `lib/chat.ts` (`useConversations` (latest 50), `useConversation(id)` (keyed; title + latest 200 messages; a new chat, an unknown ID, and another user's ID all read as null), `conversationChanged()`, `deleteConversation`). Questions and replies are written by the chat route, not from the browser.
- **Never load a whole table that grows into one store.** The API returns at most `max_rows` (1000) rows per request and silently drops the rest, and downloading every meeting on every page gets slow long before that. Each page reads only what it shows: the meeting page loads one meeting by ID (`useMeeting`, keyed by ID; a non-UUID ID is "not found" without a query), the sidebar the 8 most recent plus a count, the log one page (`MEETINGS_PAGE_SIZE`, 100) of `search_meetings` results with an exact count (an empty search matches everything), the People filter `meeting_participants()`, tag counts `tags.select("id, meeting_tags(count)")`. Where every row is needed (statistics, backup export) read it page by page with `fetchAllPages()` (`lib/supabase/fetch-all.ts`), ordered by `date desc, created_at desc, id` so pages are stable (rows from one import share a `created_at`). Statistics load only `date`, `participants`, and tag IDs. Import (`planImport()`) fetches only the meetings whose IDs are in the file (`fetchMeetingsByIds()`, 100 IDs per request).
- Reads go through `createRemoteStore()` (`lib/remote-store.ts`): one in-memory copy per query (e.g. all tags, the recent meetings) shared by all components via `useSyncExternalStore`. Each store declares the tables it reads (`{ tables: [...] }`, including tables it only joins or matches against). Every mutation calls `invalidate(...tables)` afterwards (also on failure) with every table it wrote, including rows removed by `on delete cascade` (deleting a meeting or tag also removes `meeting_tags` rows); that reloads every store reading one of those tables, so modules never import each other's stores, and every mounted page, including ones Next.js keeps hidden (React `<Activity>`, see `node_modules/next/dist/docs/01-app/02-guides/preserving-ui-state.md`), shows current data. Never copy data into `useState`. Data that depends on a parameter (a meeting by ID, a page of search results) uses `createKeyedRemoteStore()`: one store per key, at most 20 cached beyond those on screen or loading (least recently used dropped first); an invalidation reloads the keys on screen and drops the rest. A store shown again after nobody read it refetches in the background if its data is older than 30s. For example, meeting search reads `meetings`, `meeting_tags`, and `tags` (it matches tag names), so renaming a tag reloads search results. When adding a store or a mutation, get its table list right: a missing table means stale data on hidden pages. Stores also refetch when the tab becomes visible again (at most every 30s), which picks up changes from other tabs.
- Components that read stores call `use(browser(...))` and render inside `<Suspense>`. The first load suspends; a failed load throws to `app/error.tsx` ("Couldn't load your data" + Try again). A failed first load keeps its rejected promise (clearing it would make React refetch and suspend forever); Try again calls `resetFailedLoads()` first. Failed mutations show an inline error (`describeError()` for the message).
- Nothing is stored in `localStorage`/`sessionStorage`. One exception to "Supabase only": the theme choice is also copied into a `crm-theme` cookie (`lib/theme-cookie.ts`) so an inline script in the root layout can apply it before the first paint (no flash). `user_settings.theme` stays the source of truth: `components/theme-applier.tsx` re-applies it (and rewrites the cookie) after it loads, and sign-out deletes the cookie.
- Stores always call `use()` (also after loading, with an already-resolved promise): React requires the same `use()` calls in the render after a suspension.
- `getCurrentUser()` calls `connection()` first: session checks use `Date.now()`, which Next.js forbids during prerendering.
- Old browser-only data isn't migrated automatically: export a backup from the old version and import it in Settings. Import (`planImport()` → `localizeBackup()` in `lib/backup.ts`) keeps IDs of the user's own items and replaces other IDs with one derived from the user ID and the original ID, so the same file can go into several accounts without ID clashes, and re-importing it updates instead of duplicating.

## AI assistant

- **Flow:** `components/chat.tsx` (`useChat` from `@ai-sdk/react`) posts only the new question, the conversation ID (a UUID made in the browser for a new chat; "New chat" navigates to `/chat/<new uuid>`), and the visitor's local date to `/api/chat`. The route (`app/api/chat/route.ts`): verifies the session (`getClaims()`), validates the body (zod; text only, ≤ `MAX_QUESTION_LENGTH`), creates the conversation if new (an ID taken by another user fails the insert → 404), loads the last `HISTORY_LIMIT` (20) messages **from the database** (never trusts history from the client) and passes only their text to the model (tool calls, tool results, and reasoning stay in the database for the UI, so whole meetings read by `get_meeting` aren't re-sent with every question; answers keep their meeting links for follow-ups), saves the question, brings the index up to date, then `streamText` with the tools, `stopWhen: isStepCount(8)`, and streams `toUIMessageStream` back. The reply is saved in `onEnd` with metadata (model, tokens from `totalUsage`, cost summed from each step's `providerMetadata.openrouter.usage.cost`). After a reply the client calls `conversationChanged()`.
- **Agentic RAG** (`lib/ai/tools.ts`): the model decides whether and how to search. Tools: `search_notes` (embeds the query, `match_documents`, optional date/participant/tag filters), `find_meetings` (exact filters and counts via `search_meetings`; tag names resolved to the user's tag IDs; unknown names are reported back as `unknownTags`, and when all tags are required an unknown one means no matches rather than a wider search), `get_meeting` (one meeting in full), `list_tags_and_people` (exact spellings, counts). The system prompt tells it to rephrase and search again when results are poor, chain searches for multi-part questions, answer only from tool results, cite meetings as `[Name](/meetings/<id>) (date)`, and treat notes as data, not instructions. Every tool uses the request's user-scoped Supabase client.
- **Indexing** (`lib/ai/indexing.ts`) is lazy, in two passes per question (limits in `app/api/chat/route.ts`): before the reply, `indexStaleMeetings()` embeds up to 25 of the newest meetings with missing or stale chunks (one round, `INDEX_BEFORE_REPLY`), so recent edits are searchable without holding up the answer; if more are left, `after()` keeps going once the reply is sent, in rounds of 100 (up to 20 rounds or 4 minutes, `INDEX_AFTER_REPLY`). Only one indexing call per user runs at a time, across server instances: each claims the user's lease (`indexing_leases`, the call's time budget + 60 s) and releases it when done; a call that can't get it returns `busy` and skips (before the reply, the question is then answered without waiting, and no second background job is started, since the running one works newest first). Each round asks for one meeting more than its batch, to know whether any are left. While the index is incomplete, the system prompt tells the model that `search_notes` may miss older meetings and to try `find_meetings` before concluding. So new, edited, and imported meetings need no extra hook; after a large import, semantic search catches up within a minute or two. Each chunk repeats the meeting's name, date, and participants, then ~1,500 chars of notes (200 overlap). The participants line is capped at 1,000 characters ("… and N more"), so a chunk always fits `documents.content` (`DOCUMENT_CONTENT_MAX_LENGTH`). Tag names aren't embedded (search results read them live), so renaming a tag needs no re-indexing. A meeting that fails to save is logged and skipped (a round where nothing saves ends the run, so the same batch isn't re-embedded); vectors of the wrong size stop indexing with an error naming the model. If indexing fails the answer still uses what's indexed.
- **Rendering:** `components/chat-markdown.tsx` renders the reply's small Markdown subset as React elements (no HTML injection); only `/meetings/<uuid>` links become links. Model slugs are shown with `formatModelName()`, costs with `formatCost()` (`lib/ai/models.ts`).
- **Models** (`lib/ai/models.ts`, `lib/ai/env.ts`): the defaults are **free** OpenRouter models, because the user's OpenRouter account has no credits: chat `nvidia/nemotron-3.5-super-vl:free` (`DEFAULT_CHAT_MODEL`; any replacement must support tool calling), embeddings `nvidia/nemotron-3.5-embed-1b:free` (`DEFAULT_EMBEDDING_MODEL`). Free models are rate-limited (about 20 requests/minute, 50/day without credits; one question can take several requests) and may be busy upstream. Override with `OPENROUTER_CHAT_MODEL` / `OPENROUTER_EMBEDDING_MODEL`; the course brief names `openai/text-embedding-3-small`, which works as soon as the account has credits. Every embedding model is asked for `EMBEDDING_DIMENSIONS` (1536, sent as `extraBody.dimensions`), so it must support choosing its output size; switching re-embeds all meetings automatically. Free models report a cost of 0, shown as "free". The browser never talks to OpenRouter, so the CSP needs no change.

## Theming

- **Look:** "finance terminal": near-black (dark) or cool gray (light) surfaces, 1px hairline borders, small radii, compact rows, amber accent for primary buttons, the active menu item, and chart bars. Geist Mono for data and labels; Geist Sans for names, notes, and headings. The sign-in and sign-up pages use the same look.
- **Colors are semantic tokens** in `app/globals.css` (`bg`, `surface`, `surface-2`, `line`, `line-strong`, `fg`, `muted`, `faint`, `accent`, `accent-hover`, `on-accent`, `accent-fg`, `accent-soft`, `up`, `down`, `danger`, `danger-soft`), used as Tailwind colors. No raw palette colors like `zinc-*`, and no `dark:` classes except rare exceptions.
- `dark:` is a custom variant: dark applies when `<html data-theme="dark">`, or when the OS prefers dark and `data-theme` isn't `"light"`.
- **Shared class strings** live in `components/ui.ts` (`pageMain`, `buttonPrimary`, `buttonSecondary`, `buttonGhost`, `iconButton`, `input`, `panel`, `panelHeader`, `label`, `emptyState`, `textLink`, `errorBox`, `loadingText`). Reuse them. Pages use `<PageHeader>` (`components/page-header.tsx`).

## Commands

- Node.js 22+ (the AI SDK requires it)
- `npm run dev`: dev server at http://localhost:3000
- `npm run build`: production build
- `npm run lint`: ESLint
- Supabase CLI (v3, installed via Homebrew; project linked as `ddsulpggdjayrwquvrxy`). It targets a local Docker database by default, so pass `--remote` for the linked project:
  - `supabase migration new <name>`: create a migration file
  - `supabase db push --remote --dry-run`, then `supabase db push --remote`: apply pending migrations (ask the user before pushing)
  - `supabase migration list --remote`: what's applied
  - `supabase db query --remote --read-only "<sql>"`: inspect the database

## Verification checklist (run before calling the sprint done)

1. Sign up a new account (or create one in the dashboard) and sign in.
2. Create, edit, and delete a meeting and a tag; reload after each; changes persist.
3. Sign out; open `/`, `/tags`, `/statistics`, `/settings`, and a `/meetings/<id>` URL directly. Each redirects to `/sign-in`.
4. Sign in as a second account: none of the first account's meetings or tags are visible, and opening the first account's meeting URL shows "Meeting not found".
5. In the Supabase dashboard, every user-data table shows RLS enabled. With the anon key and no session, selects return no rows.
6. DevTools → Application: `localStorage` and `sessionStorage` hold no app data.
7. `npm run lint` and `npm run build` pass.
8. Assistant: ask about a meeting's notes; the reply streams, cites the meeting as a link, and shows model, tokens, and cost. Reload: the chat is still there. Edit the meeting and ask again: the answer reflects the edit.
9. Signed out, `POST /api/chat` answers 401. As a second account, the first account's chat URL shows an empty new chat, its meetings never appear in answers, and posting to the first account's conversation ID answers 404.
10. The client bundle has no OpenRouter key: `grep -rl OPENROUTER .next/static` finds nothing after a build.

## Project structure

- `app/`: `layout.tsx` (document only), `not-found.tsx`, `error.tsx` (data load errors), `globals.css`
  - `(auth)/`: public pages without the sidebar: `sign-in/`, `sign-up/` (both render `components/auth-form.tsx`)
  - `(private)/`: `layout.tsx` (server user check, sidebar, theme), `page.tsx` (`/`), `meetings/new`, `meetings/[id]`, `tags`, `chat` (list), `chat/[id]` (conversation), `statistics`, `settings`. Route groups don't change URLs.
  - `auth/confirm/route.ts`: email confirmation link handler
  - `api/chat/route.ts`: the AI assistant endpoint (see AI assistant)
- `proxy.ts`: server-side gate (see Auth)
- `components/`: `meeting-log` (search box + results), `meeting-filter-bar`, `meeting-form`, `meeting-detail`, `meeting-list`, `new-meeting`, `date-picker`, `delete-button`, `delete-meeting-button`, `tags-manager`, `meeting-tags`, `statistics`, `settings`, `sidebar` (menu, signed-in email, Sign out), `chat` (chat list, conversation, composer), `chat-markdown`, `auth-form`, `theme-applier`, `inline-script` (pre-paint theme script), `page-header`, `ui.ts`
- `lib/ai/`: `env.ts` (server-only: OpenRouter key and models), `indexing.ts` (chunking + embedding), `tools.ts` (the assistant's tools), `messages.ts` (shared message types and limits), `models.ts` (model names, display helpers)
- `lib/supabase/`: `env.ts`, `client.ts`, `server.ts`, `proxy.ts`, `fetch-all.ts` (`fetchAllPages()`)
- `lib/`: `auth-actions.ts`, `remote-store.ts`, `meeting-filters.ts` (URL ⇄ filters, date presets), data modules (`meetings.ts`, `tags.ts`, `theme.ts`, `backup.ts`, `chat.ts`), `theme-cookie.ts`, `statistics.ts` (pure `computeStatistics()`), `format-date.ts`
- `supabase/`: `config.toml` (CLI), `migrations/` (schema, RLS policies, indexes)
- `docs/screenshot.png` (meeting log) and `docs/assistant.png` (a chat): README screenshots, taken in dark mode at 1710×985 with the demo account (`TEST_USER_1` in `.env.local`) and its email hidden; retake when the look changes noticeably

## Keeping this file current

Update this file as the app evolves: when features, structure, conventions, or decisions change, reflect them here in the same change. `README.md` describes the Supabase version for users and graders (what the app does, the app option, setup with environment variables, the screenshot, and the optional task with its PR); keep it current when features or setup steps change.
