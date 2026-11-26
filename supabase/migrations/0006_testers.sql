-- Closed-test testers start with a copy of one source account's decks.
--
-- `testers` lists the testers' emails and `tester_source` names the account
-- to copy from. Neither is filled here: the repository is public, so the
-- rows live in `supabase/testers.local.sql` (git-ignored; see the
-- `.example` next to it), pasted into the SQL editor after this migration.
--
-- All three tables have RLS on and no policy: no client ever reads or
-- writes them. Only `claim_tester_decks` below, running as its owner,
-- touches them.

create table if not exists public.testers (
  email text primary key
);
alter table public.testers enable row level security;

-- One row at most: `id` can only be true.
create table if not exists public.tester_source (
  id boolean primary key default true check (id),
  user_id uuid not null references auth.users (id) on delete cascade
);
alter table public.tester_source enable row level security;

create table if not exists public.tester_claims (
  user_id uuid primary key references auth.users (id) on delete cascade,
  claimed_at bigint not null
);
alter table public.tester_claims enable row level security;

-- Copies the source account's live decks and their live cards into the
-- caller, once, when the caller's email is a tester's. Every card gets its
-- two items in the new state (mirroring `core/srs/scheduler.ts::newSrsState`),
-- so the tester reviews from zero: no reviews, attempts, lesson progress or
-- settings are copied.
--
-- The claim row is written first. A second call — another device, a second
-- sign-in, two calls racing — finds it and copies nothing, so a tester's own
-- edits and reviews are never overwritten. `on conflict do nothing` on the
-- copies is a second guard for rows the tester already has.
--
-- Timestamps are now, not the source's, so the tester's next sync pulls
-- every copied row (`core/sync` pulls by `updated_at`).
--
-- security definer: the caller cannot read the source account's rows under
-- RLS. search_path is empty so nothing in the caller's path can shadow the
-- tables. An anonymous caller has no uid and no email, and is not a tester.
create or replace function public.claim_tester_decks()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  source uuid;
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  deck_count integer;
  card_count integer;
  bundle_list text[];
begin
  select s.user_id into source from public.tester_source s;
  if caller is null
    or source is null
    or caller = source
    or not exists (select 1 from public.testers t where lower(t.email) = caller_email)
  then
    return jsonb_build_object('tester', false);
  end if;

  insert into public.tester_claims (user_id, claimed_at) values (caller, now_ms)
  on conflict (user_id) do nothing;
  if not found then
    return jsonb_build_object('tester', true, 'imported', false);
  end if;

  insert into public.decks (id, user_id, name, description, color_token, tag, translation_lang, bundle, created_at, updated_at, deleted_at)
  select d.id, caller, d.name, d.description, d.color_token, d.tag, d.translation_lang, d.bundle, now_ms, now_ms, null
  from public.decks d
  where d.user_id = source and d.deleted_at is null
  on conflict (user_id, id) do nothing;
  get diagnostics deck_count = row_count;

  -- Items only for the cards this call inserted: a card the tester already
  -- had keeps its own items, and no early production item stops their
  -- writing session from seeding one.
  with copied as (
    insert into public.cards (id, user_id, deck_id, hanzi, pinyin, zhuyin, translation, pos, example, example_pinyin, example_translation, tags, note, created_at, updated_at, deleted_at)
    select c.id, caller, c.deck_id, c.hanzi, c.pinyin, c.zhuyin, c.translation, c.pos, c.example, c.example_pinyin, c.example_translation, c.tags, c.note, now_ms, now_ms, null
    from public.cards c
    join public.decks d on d.user_id = c.user_id and d.id = c.deck_id
    where c.user_id = source and c.deleted_at is null and d.deleted_at is null
    on conflict (user_id, id) do nothing
    returning id
  )
  insert into public.items (id, user_id, card_id, dir, suspended, state, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, learning_steps, last_review, updated_at)
  select copied.id || ':' || dir.value, caller, copied.id, dir.value, false, 'new', now_ms, 0, 0, 0, 0, 0, 0, 0, null, now_ms
  from copied
  cross join (values ('recognition'), ('production')) as dir (value)
  on conflict (user_id, id) do nothing;
  get diagnostics card_count = row_count;
  card_count := card_count / 2;

  select coalesce(array_agg(distinct d.bundle), '{}') into bundle_list
  from public.decks d
  where d.user_id = source and d.deleted_at is null;

  return jsonb_build_object(
    'tester', true,
    'imported', true,
    'decks', deck_count,
    'cards', card_count,
    'bundles', to_jsonb(bundle_list)
  );
end;
$$;

revoke all on function public.claim_tester_decks() from public, anon;
grant execute on function public.claim_tester_decks() to authenticated;
