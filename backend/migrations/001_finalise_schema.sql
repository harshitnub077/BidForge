-- ============================================================================
-- 001 — Schema finalisation
--
-- Run this against an existing database created from `supabase_schema.sql`.
-- Every statement is written to be safe to re-run.
--
-- Fixes, in order of severity:
--
--   1. `rfp_questions`, `templates` and `usage_events` never had row level
--      security enabled. The anon key ships to the browser, so any signed-in
--      user could read every organisation's rows in those three tables.
--   2. The `proposals` status CHECK rejected 'submitted', which is the value the
--      repository UI writes. Every status change to Submitted failed at the
--      database while the UI reported success.
--   3. `organizations` had RLS enabled with no policy at all, so it was
--      unreadable rather than isolated.
--   4. The storage policy allowed any authenticated user to read any file in
--      `rfp-documents`. Nothing writes to that bucket today (uploads are parsed
--      in memory), but the policy would leak confidential RFPs the moment
--      something did.
--   5. No `updated_at`, and no index on the columns every dashboard query
--      filters and sorts by.
-- ============================================================================

-- ── 1. Status vocabulary ───────────────────────────────────────────────────
-- 'submitted' is what the UI calls it; 'sent' and 'review' are kept so existing
-- rows stay valid.
alter table proposals drop constraint if exists proposals_status_check;

alter table proposals
  add constraint proposals_status_check
  check (status in ('draft', 'review', 'submitted', 'sent', 'won', 'lost'));

-- ── 2. Timestamps ──────────────────────────────────────────────────────────
alter table proposals add column if not exists updated_at timestamptz default now();

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists proposals_touch_updated_at on proposals;
create trigger proposals_touch_updated_at
  before update on proposals
  for each row execute procedure public.touch_updated_at();

-- ── 3. Indexes for the dashboard queries ───────────────────────────────────
-- Every dashboard endpoint filters on user_id and orders by generated_at.
create index if not exists proposals_user_generated_idx
  on proposals (user_id, generated_at desc);

create index if not exists proposals_org_idx on proposals (org_id);
create index if not exists documents_org_idx on documents (org_id);
create index if not exists rfp_questions_proposal_idx on rfp_questions (proposal_id);

-- ── 4. Row level security on the three unprotected tables ──────────────────
alter table rfp_questions enable row level security;
alter table templates enable row level security;
alter table usage_events enable row level security;

-- Reused by every policy below. STABLE so the planner calls it once per query.
create or replace function public.current_org_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select org_id from profiles where id = auth.uid();
$$;

drop policy if exists "org_isolation" on templates;
create policy "org_isolation" on templates
  using (org_id = public.current_org_id())
  with check (org_id = public.current_org_id());

drop policy if exists "org_isolation" on usage_events;
create policy "org_isolation" on usage_events
  using (org_id = public.current_org_id())
  with check (org_id = public.current_org_id());

-- rfp_questions has no org_id of its own; it inherits isolation from the
-- proposal it belongs to.
drop policy if exists "org_isolation_via_proposal" on rfp_questions;
create policy "org_isolation_via_proposal" on rfp_questions
  using (
    exists (
      select 1 from proposals p
      where p.id = rfp_questions.proposal_id
        and p.org_id = public.current_org_id()
    )
  )
  with check (
    exists (
      select 1 from proposals p
      where p.id = rfp_questions.proposal_id
        and p.org_id = public.current_org_id()
    )
  );

-- ── 5. Organizations: readable by its own members ──────────────────────────
drop policy if exists "own_org_readable" on organizations;
create policy "own_org_readable" on organizations
  for select using (id = public.current_org_id());

-- Admins may rename their own organisation; nobody may create or delete one
-- from the client (the signup trigger owns that, as SECURITY DEFINER).
drop policy if exists "admins_update_own_org" on organizations;
create policy "admins_update_own_org" on organizations
  for update using (
    id = public.current_org_id()
    and exists (
      select 1 from profiles
      where id = auth.uid() and role = 'admin'
    )
  );

-- ── 6. Replace the placeholder storage policy ──────────────────────────────
-- The original comment admitted it was a stub: it checked only that the caller
-- was some authenticated user. Scope it to the org_id path prefix instead, which
-- is the layout the original schema documented ('org_id/filename.pdf').
drop policy if exists "org_isolated_storage" on storage.objects;
create policy "org_isolated_storage" on storage.objects
  for all using (
    bucket_id = 'rfp-documents'
    and (storage.foldername(name))[1] = public.current_org_id()::text
  )
  with check (
    bucket_id = 'rfp-documents'
    and (storage.foldername(name))[1] = public.current_org_id()::text
  );

-- ── 7. Make the existing policies explicit about writes ────────────────────
-- FOR ALL with no `with check` falls back to the `using` expression, which
-- happens to be correct here — but relying on that fallback is how a later edit
-- to `using` silently opens up inserts.
drop policy if exists "org_isolation" on proposals;
create policy "org_isolation" on proposals
  using (org_id = public.current_org_id())
  with check (org_id = public.current_org_id());

drop policy if exists "org_isolation" on documents;
create policy "org_isolation" on documents
  using (org_id = public.current_org_id())
  with check (org_id = public.current_org_id());
