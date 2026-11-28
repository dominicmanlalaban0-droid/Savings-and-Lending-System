-- S15 · Member payment confirmation submission (spec §4 M3, §5; decisions D1, D8, D13).
--
--   * public.contribution_payment_submissions — a member's "I paid my contribution" notice:
--                                                amount (bigint centavos, D1), date, method,
--                                                reference no., optional fund-location hint,
--                                                note and optional receipt image (D8).
--   * public.submit_contribution_payment(...)  — the ONLY write path for members. member_id is
--                                                derived from the caller's profile, never from
--                                                input; the caller must be an ACTIVE member
--                                                (D13); the row is always 'pending'.
--   * public.payment_fund_locations()          — id + name of active fund locations, so a
--                                                member can say where they paid (members cannot
--                                                read financial_accounts).
--   * Storage bucket `payment-receipts`        — private; ≤ 5 MB; jpeg/png/webp/pdf. Objects
--                                                live under `<auth.uid()>/<uuid>.<ext>`.
--
-- Money rules (AGENTS.md):
--   2. A submission is NOT money: it creates no ledger row and no contributions row and so
--      never touches account_balances or member_contribution_totals. Verification (S16) is the
--      only path from a submission to a verified contribution (via record_contribution's ledger
--      post) and links it through contribution_id.
--   3. Append-only: no row is ever deleted or truncated (every role, incl. the owner). The
--      member-entered fields can never change after submit; the only allowed update is the
--      single review transition pending → verified | rejected (S16), after which the row is
--      frozen.
--
-- Security: RLS — a member reads only their own submissions; admins read all; anon nothing.
-- No API role (authenticated, service_role, anon) has INSERT/UPDATE/DELETE/TRUNCATE.
-- Storage RLS on storage.objects (bucket payment-receipts): a member may INSERT/SELECT only
-- under their own uid prefix, admins may SELECT all, nobody may UPDATE/DELETE via the API.
-- Audited (audit.attach).

-- ---------------------------------------------------------------------------
-- Helper: is the caller linked to an ACTIVE member? (D13: contributions need active)
-- ---------------------------------------------------------------------------
create function public.is_active_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.profiles p
      join public.members m on m.id = p.member_id
     where p.id = (select auth.uid())
       and m.status = 'active'
  );
$$;

comment on function public.is_active_member() is
  'True iff the calling user''s profile is linked to a member whose status is active.';

-- ---------------------------------------------------------------------------
-- contribution_payment_submissions
-- ---------------------------------------------------------------------------
create sequence public.payment_submission_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.contribution_payment_submissions (
  id uuid primary key default gen_random_uuid(),
  submission_code text not null unique
    default ('PS-' || lpad(nextval('public.payment_submission_code_seq')::text, 6, '0'))
    constraint payment_submissions_code_format check (submission_code ~ '^PS-[0-9]{6}$'),
  member_id uuid not null references public.members (id) on delete restrict,
  amount_centavos bigint not null
    constraint payment_submissions_amount_positive check (amount_centavos > 0)
    constraint payment_submissions_amount_cap check (amount_centavos <= 100000000000000),
  -- current_date is UTC in the database; +1 day allows "today" in Asia/Manila (UTC+8).
  paid_on date not null
    constraint payment_submissions_paid_on_not_future check (paid_on <= current_date + 1)
    constraint payment_submissions_paid_on_sane check (paid_on >= date '2000-01-01'),
  payment_method public.payment_method not null,
  reference_no text null
    constraint payment_submissions_reference_no_valid
      check (reference_no is null or (btrim(reference_no) <> '' and char_length(reference_no) <= 100)),
  account_hint uuid null references public.financial_accounts (id) on delete restrict,
  member_note text null
    constraint payment_submissions_member_note_valid
      check (member_note is null or (btrim(member_note) <> '' and char_length(member_note) <= 500)),
  -- D8: `<submitter uid>/<uuid>.<ext>` inside the private payment-receipts bucket; a receipt
  -- backs at most one submission.
  receipt_path text null unique
    constraint payment_submissions_receipt_path_format check (
      receipt_path is null
      or receipt_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|pdf)$'
    ),
  status public.contribution_status not null default 'pending',
  reviewed_by uuid null references public.profiles (id) on delete restrict,
  reviewed_at timestamptz null,
  review_remarks text null
    constraint payment_submissions_review_remarks_valid
      check (review_remarks is null or (btrim(review_remarks) <> '' and char_length(review_remarks) <= 500)),
  contribution_id uuid null unique references public.contributions (id) on delete restrict,
  submitted_by uuid not null default auth.uid() references public.profiles (id) on delete restrict,
  submitted_at timestamptz not null default now(),

  -- The receipt must sit under the submitter's own folder.
  constraint payment_submissions_receipt_owner check (
    receipt_path is null or split_part(receipt_path, '/', 1) = submitted_by::text
  ),
  -- pending: unreviewed, unlinked. verified: reviewed and linked to its contribution.
  -- rejected: reviewed with a reason, unlinked.
  constraint payment_submissions_status_fields check (
    case status
      when 'pending' then
        reviewed_by is null and reviewed_at is null and review_remarks is null
        and contribution_id is null
      when 'verified' then
        reviewed_by is not null and reviewed_at is not null and contribution_id is not null
      else
        reviewed_by is not null and reviewed_at is not null and review_remarks is not null
        and contribution_id is null
    end
  )
);

alter sequence public.payment_submission_code_seq
  owned by public.contribution_payment_submissions.submission_code;

create index payment_submissions_member_idx
  on public.contribution_payment_submissions (member_id, status);
create index payment_submissions_status_idx
  on public.contribution_payment_submissions (status, submitted_at);
create index payment_submissions_account_hint_idx
  on public.contribution_payment_submissions (account_hint);
create index payment_submissions_submitted_by_idx
  on public.contribution_payment_submissions (submitted_by);

comment on table public.contribution_payment_submissions is
  'Member payment confirmations (spec M3). PENDING submissions have no balance effect: no ledger '
  'or contributions row is created until an admin verifies (S16). Never deleted; member fields '
  'immutable. Write only via submit_contribution_payment().';
comment on column public.contribution_payment_submissions.account_hint is
  'Fund location where the member says they paid (a hint for the treasurer, not a posting).';
comment on column public.contribution_payment_submissions.receipt_path is
  'D8: optional receipt object name in the private payment-receipts bucket (<uid>/<uuid>.<ext>).';
comment on column public.contribution_payment_submissions.contribution_id is
  'The verified contribution created when the submission is verified (S16).';

-- ---------------------------------------------------------------------------
-- Guards (BEFORE triggers fire for every role, including the owner)
-- ---------------------------------------------------------------------------
create function public.payment_submissions_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'pending' then
    raise exception 'a payment submission is always created as pending' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger payment_submissions_before_insert
  before insert on public.contribution_payment_submissions
  for each row execute function public.payment_submissions_before_insert();

-- Only one review transition (pending → verified | rejected) is allowed; the member's fields
-- never change. A verification must link a verified contribution (not a withdrawal) of the
-- same member and amount.
create function public.payment_submissions_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'pending' then
    raise exception 'payment submission % is % and cannot be changed', old.submission_code,
      old.status using errcode = '42501';
  end if;
  if new.status = 'pending' then
    raise exception 'a pending payment submission can only be verified or rejected'
      using errcode = '42501';
  end if;
  if new.id <> old.id
     or new.submission_code <> old.submission_code
     or new.member_id <> old.member_id
     or new.amount_centavos <> old.amount_centavos
     or new.paid_on <> old.paid_on
     or new.payment_method <> old.payment_method
     or new.reference_no is distinct from old.reference_no
     or new.account_hint is distinct from old.account_hint
     or new.member_note is distinct from old.member_note
     or new.receipt_path is distinct from old.receipt_path
     or new.submitted_by <> old.submitted_by
     or new.submitted_at <> old.submitted_at then
    raise exception 'submitted payment details cannot be changed' using errcode = '42501';
  end if;
  if new.status = 'verified' and not exists (
    select 1 from public.contributions c
     where c.id = new.contribution_id
       and c.status = 'verified'
       and c.kind = 'contribution'
       and c.member_id = new.member_id
       and c.amount_centavos = new.amount_centavos
  ) then
    raise exception 'a verified submission must link a verified contribution of the same member and amount'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger payment_submissions_before_update
  before update on public.contribution_payment_submissions
  for each row execute function public.payment_submissions_before_update();

create trigger payment_submissions_no_delete
  before delete on public.contribution_payment_submissions
  for each row execute function public.ledger_prevent_delete();

create trigger payment_submissions_no_truncate
  before truncate on public.contribution_payment_submissions
  for each statement execute function public.ledger_prevent_delete();

-- ---------------------------------------------------------------------------
-- D8 · private receipt bucket
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-receipts', 'payment-receipts', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
);

-- Members upload only into their own folder, with the exact name shape the app uses, and only
-- while they are an active member (only they can submit).
create policy payment_receipts_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'payment-receipts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|pdf)$'
    and owner_id = (select auth.uid())::text
    and (select public.is_active_member())
  );

create policy payment_receipts_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'payment-receipts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy payment_receipts_admin_select on storage.objects
  for select to authenticated
  using (bucket_id = 'payment-receipts' and (select public.is_admin()));

-- No UPDATE or DELETE policies for payment-receipts: with RLS on, the API can neither
-- overwrite (upsert) nor remove a receipt.

-- ---------------------------------------------------------------------------
-- payment_fund_locations (members + admins)
-- ---------------------------------------------------------------------------
create function public.payment_fund_locations()
returns table (id uuid, name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (public.is_admin() or public.current_member_id() is not null) then
    raise exception 'only members and administrators can list fund locations'
      using errcode = '42501';
  end if;
  return query
    select a.id, a.name
      from public.financial_accounts a
     where a.is_active
     order by a.name;
end;
$$;

comment on function public.payment_fund_locations() is
  'Active fund locations (id, name only) for the member payment confirmation form.';

-- ---------------------------------------------------------------------------
-- submit_contribution_payment (members)
-- ---------------------------------------------------------------------------
create function public.submit_contribution_payment(
  p_amount_centavos bigint,
  p_paid_on date,
  p_payment_method public.payment_method,
  p_reference_no text default null,
  p_account_hint uuid default null,
  p_member_note text default null,
  p_receipt_path text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_member public.members%rowtype;
  v_receipt text := nullif(btrim(p_receipt_path), '');
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'sign in to submit a payment confirmation' using errcode = '42501';
  end if;

  -- The member is the caller's own (never taken from input).
  select m.* into v_member
    from public.profiles p
    join public.members m on m.id = p.member_id
   where p.id = v_uid;
  if not found then
    raise exception 'only members can submit payment confirmations' using errcode = '42501';
  end if;
  -- D13: new contributions only for active members.
  if v_member.status <> 'active' then
    raise exception 'member % is %: only active members can submit contributions',
      v_member.member_code, v_member.status using errcode = '42501';
  end if;

  if p_amount_centavos is null or p_paid_on is null or p_payment_method is null then
    raise exception 'amount, payment date and payment method are required' using errcode = '22004';
  end if;
  if p_amount_centavos <= 0 then
    raise exception 'amount must be greater than zero' using errcode = '22023';
  end if;
  if p_amount_centavos > 100000000000000 then
    raise exception 'amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;
  if p_paid_on > current_date + 1 then
    raise exception 'the payment date cannot be in the future' using errcode = '22023';
  end if;
  if p_paid_on < date '2000-01-01' then
    raise exception 'the payment date is too far in the past' using errcode = '22023';
  end if;

  if p_account_hint is not null and not exists (
    select 1 from public.financial_accounts a where a.id = p_account_hint and a.is_active
  ) then
    raise exception 'fund location not found or inactive' using errcode = '22023';
  end if;

  -- D8: the receipt must be the caller's own, already uploaded object.
  if v_receipt is not null then
    if split_part(v_receipt, '/', 1) <> v_uid::text then
      raise exception 'the receipt must be uploaded to your own folder' using errcode = '42501';
    end if;
    if not exists (
      select 1 from storage.objects o
       where o.bucket_id = 'payment-receipts'
         and o.name = v_receipt
         and o.owner_id = v_uid::text
    ) then
      raise exception 'receipt not found; upload it first' using errcode = '22023';
    end if;
  end if;

  insert into public.contribution_payment_submissions (
    member_id, amount_centavos, paid_on, payment_method, reference_no, account_hint,
    member_note, receipt_path, status, submitted_by
  ) values (
    v_member.id, p_amount_centavos, p_paid_on, p_payment_method, nullif(btrim(p_reference_no), ''),
    p_account_hint, nullif(btrim(p_member_note), ''), v_receipt, 'pending', v_uid
  )
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.submit_contribution_payment(bigint, date, public.payment_method, text,
  uuid, text, text) is
  'Active members only. Records a PENDING payment confirmation for the caller''s own member '
  'record. No ledger or contribution row is created (zero balance effect until S16 verifies).';

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.contribution_payment_submissions enable row level security;

create policy payment_submissions_admin_select on public.contribution_payment_submissions
  for select to authenticated
  using ((select public.is_admin()));

create policy payment_submissions_select_own on public.contribution_payment_submissions
  for select to authenticated
  using (member_id = (select public.current_member_id()));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on table public.contribution_payment_submissions
  from public, anon, authenticated, service_role;
revoke all on sequence public.payment_submission_code_seq
  from public, anon, authenticated, service_role;

grant select on table public.contribution_payment_submissions to authenticated;

revoke execute on function public.submit_contribution_payment(bigint, date, public.payment_method,
  text, uuid, text, text) from public, anon, service_role;
grant execute on function public.submit_contribution_payment(bigint, date, public.payment_method,
  text, uuid, text, text) to authenticated;

revoke execute on function public.payment_fund_locations() from public, anon, service_role;
grant execute on function public.payment_fund_locations() to authenticated;

revoke execute on function public.is_active_member() from public, anon, service_role;
grant execute on function public.is_active_member() to authenticated;

revoke execute on function public.payment_submissions_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.payment_submissions_before_update()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
select audit.attach('public.contribution_payment_submissions');
