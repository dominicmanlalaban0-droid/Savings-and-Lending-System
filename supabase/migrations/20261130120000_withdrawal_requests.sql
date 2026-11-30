-- S37c · Member withdrawal requests (owner decisions D32, D26 §2, D29; D9, D12, D13, D18, D25).
--
-- Members request a savings withdrawal in the portal; the admin/treasurer reviews it (approve the
-- full amount, approve a different/lower amount, reject with a reason, or ask for more
-- information) and finally RELEASES the money. Only the release moves money.
--
--   * public.withdrawal_requests — one row per request (code WR-000001). Three distinct amounts
--     (D32): requested_amount_centavos (member, any amount > 0 up to the S13 per-transaction cap,
--     never blocked for exceeding savings), approved_amount_centavos (admin-authorized maximum),
--     released_amount_centavos (actually paid). Status machine:
--
--         pending ──► needs_info ──► pending            (member responds)
--         pending / needs_info ──► approved | rejected | cancelled (cancel: member only)
--         approved ──► approved                         (modify_approved_withdrawal)
--         approved ──► released | rejected
--         released, rejected, cancelled: terminal (nothing may change afterwards)
--
--     A BEFORE UPDATE guard (every role, the table owner included) enforces exactly these
--     transitions, keeps requested_amount_centavos / member / requester / dates of the request
--     immutable, never lets released_* change once set, only lets approved_amount change while
--     the request is (or becomes) approved, and on release checks that released_contribution_id
--     is the verified, non-reversal savings withdrawal of the same member for exactly the released
--     amount. DELETE and TRUNCATE are refused.
--
--   * Released ≤ Approved, always (D32, owner-confirmed): table CHECK
--     withdrawal_requests_released_le_approved (holds for ANY role, including postgres) AND an
--     explicit check in release_withdrawal_request (errcode 23514). To release more, the admin
--     must first modify the approved amount (same balance validation, audited old → new).
--
--   * No balance effect before release: submit / respond / cancel / approve / modify / reject /
--     request-info write only this table and notifications. Nothing touches contributions, the
--     ledger, withdrawal allocations, fund balances, eligible bases or report totals.
--
--   * Release: release_withdrawal_request posts the real withdrawal through the existing shared
--     path public.post_verified_contribution(..., kind 'withdrawal', ...) IN THE SAME TRANSACTION
--     (D9 savings check, D12 no fund-location overdraft via the central ledger trigger, D25
--     component allocation, D26 central date guards, D13 inactive/suspended allowed) and links
--     released_contribution_id. The release date is the actual date the money moves: ≤ Manila
--     today (D26) and not before the (latest) approval date.
--
--   * Balance validation (documented rule): the amount an admin may approve, modify to, or release
--     is limited by the member's AVAILABLE savings for this request =
--         member_savings_centavos(member)                       (D9 + D23: verified only)
--       − Σ approved_amount_centavos of the member's OTHER requests in status 'approved'
--         (approved but not yet released — already earmarked).
--     Checked at approval, at modification and again at release (savings may have dropped in
--     between, e.g. a direct admin withdrawal). post_verified_contribution re-checks D9/D25 too.
--     Pending / needs_info requests reserve nothing.
--     D36 (owner 2026-11-30): Available Savings = Actual Savings − Pending Approved Withdrawal
--     reservations (approved, unreleased) − other holds (none yet). Reservations never touch the
--     ledger; cancel / reject before release returns them automatically (they are derived from
--     status). Direct admin withdrawals (record_contribution kind 'withdrawal', adjust_contribution
--     replacement withdrawals) are also limited to Available Savings — see the end of this file.
--
--   * Concurrency: every RPC locks the request row FOR UPDATE first, then (approve / modify /
--     release) the member row FOR NO KEY UPDATE — the same member lock post_verified_contribution
--     takes — so two approvals/releases can neither both pass a stale balance check nor release
--     the same request twice (the second waits, then sees status 'released' and is refused).
--
--   * D18: self_approved is set when the acting admin's linked member record (or own member_id)
--     is the request's member at approval / modification / release; it never goes back to false.
--     No second admin is required. Visible in the admin queue.
--
--   * D13: inactive and suspended members may submit requests (and be released to).
--
--   * Security: RLS — members SELECT only their own member's rows; admins all; anon nothing. No
--     API role holds INSERT / UPDATE / DELETE / TRUNCATE; every write goes through the SECURITY
--     DEFINER RPCs below (search_path ''). audit.attach() records every insert and every update
--     (status, amounts old → new, reasons, actor, timestamps).
--
--   * Member RPCs (own member record only, via profiles.member_id):
--       submit_withdrawal_request(p_amount_centavos, p_requested_release_date, p_reason)
--         requested release date is informational, must not be in the past (Manila), may be in
--         the future and never posts anything.
--       respond_withdrawal_request(p_id, p_response)      needs_info → pending
--       cancel_withdrawal_request(p_id)                    pending / needs_info → cancelled
--     Another member's request id behaves exactly like an unknown id (42501, no leak).
--   * Admin RPCs (is_admin()):
--       approve_withdrawal_request(p_id, p_approved_amount_centavos, p_reason)
--         from pending or needs_info; reason required when approved ≠ requested, and ALWAYS
--         when approving from needs_info (D37; the unanswered info_request is kept).
--       request_withdrawal_info(p_id, p_message)          pending → needs_info
--       reject_withdrawal_request(p_id, p_reason)         pending / needs_info / approved
--       modify_approved_withdrawal(p_id, p_new_approved_amount_centavos, p_reason)
--       release_withdrawal_request(p_id, p_released_amount_centavos, p_release_date,
--                                  p_payment_method, p_account_id, p_reference_no)
--       withdrawal_request_queue(p_status, p_member_id)   admin list with available savings and
--                                                         an exceeds-available flag (exact text
--                                                         money columns).
--
--   * D29 notifications (S37a helpers; event keys dedupe; same transaction):
--       admins: withdrawal_request_submitted:<id> (action, awaiting approval)
--               withdrawal_request_responded:<id>.<round> (action, member answered)
--               withdrawal_approved:<id>.<version> (action, approved awaiting release)
--               withdrawal_request_cancelled:<id> (info)
--       member: withdrawal_request_submitted:<id> (info; pending, nothing deducted)
--               withdrawal_info_requested:<id>.<round> (action, with the admin's message)
--               withdrawal_approved:<id>.<version> (info; approved amount, nothing deducted until
--                 release, notes a difference from the requested amount)
--               withdrawal_rejected:<id> (info, + reason)
--               withdrawal_released:<id> (info; released amount, date, reference, remaining
--                 savings)
--     <round> = info_round (1, 2, … per info request); <version> = approval_version (1 at
--     approval, +1 per modification).

-- ---------------------------------------------------------------------------
-- Types, sequence, table
-- ---------------------------------------------------------------------------
create type public.withdrawal_request_status as enum (
  'pending', 'needs_info', 'approved', 'rejected', 'released', 'cancelled'
);

create sequence public.withdrawal_request_code_seq;

create table public.withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  code text not null unique
    default ('WR-' || lpad(nextval('public.withdrawal_request_code_seq')::text, 6, '0'))
    constraint withdrawal_requests_code_format check (code ~ '^WR-[0-9]{6,}$'),
  member_id uuid not null references public.members (id) on delete restrict,
  requested_by uuid not null references public.profiles (id) on delete restrict,
  requested_amount_centavos bigint not null
    constraint withdrawal_requests_requested_positive check (requested_amount_centavos > 0)
    constraint withdrawal_requests_requested_cap
      check (requested_amount_centavos <= 100000000000000),
  requested_release_date date null,
  member_reason text null
    constraint withdrawal_requests_member_reason_length check (char_length(member_reason) <= 1000),
  status public.withdrawal_request_status not null default 'pending',

  approved_amount_centavos bigint null
    constraint withdrawal_requests_approved_positive
      check (approved_amount_centavos is null
             or (approved_amount_centavos > 0 and approved_amount_centavos <= 100000000000000)),
  approved_by uuid null references public.profiles (id) on delete restrict,
  approved_at timestamptz null,
  approval_version integer not null default 0
    constraint withdrawal_requests_approval_version_valid check (approval_version >= 0),
  decision_reason text null
    constraint withdrawal_requests_decision_reason_length
      check (char_length(decision_reason) <= 1000),
  self_approved boolean not null default false,

  rejection_reason text null
    constraint withdrawal_requests_rejection_reason_length
      check (char_length(rejection_reason) <= 1000),
  rejected_by uuid null references public.profiles (id) on delete restrict,
  rejected_at timestamptz null,

  info_request text null
    constraint withdrawal_requests_info_request_length check (char_length(info_request) <= 1000),
  info_requested_by uuid null references public.profiles (id) on delete restrict,
  info_requested_at timestamptz null,
  info_round integer not null default 0
    constraint withdrawal_requests_info_round_valid check (info_round >= 0),
  member_response text null
    constraint withdrawal_requests_member_response_length
      check (char_length(member_response) <= 1000),
  responded_at timestamptz null,
  cancelled_at timestamptz null,

  released_amount_centavos bigint null
    constraint withdrawal_requests_released_positive
      check (released_amount_centavos is null or released_amount_centavos > 0),
  released_on date null,
  released_contribution_id uuid null unique
    references public.contributions (id) on delete restrict,
  released_by uuid null references public.profiles (id) on delete restrict,
  released_at timestamptz null,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- D32: Released ≤ Approved, always, for every role. No override.
  constraint withdrawal_requests_released_le_approved check (
    released_amount_centavos is null
    or (approved_amount_centavos is not null
        and released_amount_centavos <= approved_amount_centavos)
  ),
  -- approved / released ⇒ the approval is recorded.
  constraint withdrawal_requests_approved_fields check (
    status not in ('approved', 'released')
    or (approved_amount_centavos is not null and approved_by is not null
        and approved_at is not null and approval_version >= 1)
  ),
  -- released ⇔ every released_* field is set.
  constraint withdrawal_requests_released_fields check (
    (status = 'released'
     and released_amount_centavos is not null and released_on is not null
     and released_contribution_id is not null and released_by is not null
     and released_at is not null)
    or (status <> 'released'
        and released_amount_centavos is null and released_on is null
        and released_contribution_id is null and released_by is null and released_at is null)
  ),
  -- rejected ⇒ a non-blank reason (and who/when).
  constraint withdrawal_requests_rejected_fields check (
    status <> 'rejected'
    or (rejection_reason ~ '[^[:space:]]' and rejected_by is not null and rejected_at is not null)
  ),
  -- needs_info ⇒ the admin's message.
  constraint withdrawal_requests_needs_info_fields check (
    status <> 'needs_info' or (info_request ~ '[^[:space:]]' and info_round >= 1)
  ),
  constraint withdrawal_requests_cancelled_fields check (
    status <> 'cancelled' or cancelled_at is not null
  ),
  -- An approved amount different from the requested one always carries a reason (D32).
  constraint withdrawal_requests_partial_reason check (
    approved_amount_centavos is null
    or approved_amount_centavos = requested_amount_centavos
    or decision_reason ~ '[^[:space:]]'
  )
);

create index withdrawal_requests_member_idx
  on public.withdrawal_requests (member_id, created_at desc);
create index withdrawal_requests_status_idx
  on public.withdrawal_requests (status, created_at);

comment on table public.withdrawal_requests is
  'S37c / D32 member withdrawal requests: Requested, Approved and Released amounts. No balance '
  'effect until release; release posts through post_verified_contribution in the same '
  'transaction. Released ≤ Approved is a table CHECK. Writes only via the request RPCs.';
comment on column public.withdrawal_requests.requested_amount_centavos is
  'D32: the amount the member asked for. Any amount > 0 (≤ the S13 cap); never auto-rejected for '
  'exceeding savings. Immutable.';
comment on column public.withdrawal_requests.approved_amount_centavos is
  'D32: the maximum the admin authorized (validated against available savings). Changes only '
  'through modify_approved_withdrawal (audited).';
comment on column public.withdrawal_requests.released_amount_centavos is
  'D32: the amount actually paid; ≤ approved_amount_centavos (CHECK). Immutable once set.';
comment on column public.withdrawal_requests.requested_release_date is
  'Informational date the member would like the money; never posts anything (D26).';
comment on column public.withdrawal_requests.self_approved is
  'D18: the acting admin''s own (linked) member record is the request''s member.';

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
create function public.withdrawal_requests_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'pending'
     or new.approved_amount_centavos is not null or new.approved_by is not null
     or new.approved_at is not null or new.approval_version <> 0
     or new.decision_reason is not null or new.self_approved
     or new.rejection_reason is not null or new.rejected_by is not null
     or new.rejected_at is not null
     or new.info_request is not null or new.info_requested_by is not null
     or new.info_requested_at is not null or new.info_round <> 0
     or new.member_response is not null or new.responded_at is not null
     or new.cancelled_at is not null
     or new.released_amount_centavos is not null or new.released_on is not null
     or new.released_contribution_id is not null or new.released_by is not null
     or new.released_at is not null then
    raise exception 'a withdrawal request must be created pending, without any decision'
      using errcode = '23514';
  end if;
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$$;

create trigger withdrawal_requests_before_insert
  before insert on public.withdrawal_requests
  for each row execute function public.withdrawal_requests_before_insert();

create function public.withdrawal_requests_before_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ok boolean;
  v_c public.contributions%rowtype;
begin
  -- Identity of the request never changes; the requested amount is immutable (D32).
  if new.id is distinct from old.id or new.code is distinct from old.code
     or new.member_id is distinct from old.member_id
     or new.requested_by is distinct from old.requested_by
     or new.requested_amount_centavos is distinct from old.requested_amount_centavos
     or new.requested_release_date is distinct from old.requested_release_date
     or new.member_reason is distinct from old.member_reason
     or new.created_at is distinct from old.created_at then
    raise exception 'the requested amount and the request details cannot change after submission'
      using errcode = '42501';
  end if;

  -- Released fields never change once set (and a released request is terminal anyway).
  if old.released_amount_centavos is not null and (
       new.released_amount_centavos is distinct from old.released_amount_centavos
       or new.released_on is distinct from old.released_on
       or new.released_contribution_id is distinct from old.released_contribution_id
       or new.released_by is distinct from old.released_by
       or new.released_at is distinct from old.released_at) then
    raise exception 'a released withdrawal cannot be changed' using errcode = '42501';
  end if;

  if old.status in ('released', 'rejected', 'cancelled') then
    raise exception 'withdrawal request % is %: it can no longer change', old.code, old.status
      using errcode = '42501';
  end if;

  v_ok := case old.status
    when 'pending' then new.status in ('needs_info', 'approved', 'rejected', 'cancelled')
    when 'needs_info' then new.status in ('pending', 'approved', 'rejected', 'cancelled')
    when 'approved' then new.status in ('approved', 'released', 'rejected')
    else false
  end;
  if not v_ok then
    raise exception 'illegal withdrawal request transition % → %', old.status, new.status
      using errcode = '42501';
  end if;

  -- The approved amount is set / changed only by an approval or a modification.
  if new.approved_amount_centavos is distinct from old.approved_amount_centavos
     and new.status <> 'approved' then
    raise exception 'the approved amount can only change by approving or modifying the approval'
      using errcode = '42501';
  end if;
  if new.status = 'approved'
     and (new.approved_amount_centavos is distinct from old.approved_amount_centavos
          or old.status <> 'approved')
     and new.approval_version <> old.approval_version + 1 then
    raise exception 'every approval / modification must increase approval_version by one'
      using errcode = '42501';
  end if;
  if new.approval_version < old.approval_version or new.info_round < old.info_round then
    raise exception 'withdrawal request counters cannot go back' using errcode = '42501';
  end if;
  if old.self_approved and not new.self_approved then
    raise exception 'the self-approved flag cannot be cleared (D18)' using errcode = '42501';
  end if;

  -- Released fields only on approved → released, pointing at the real posted withdrawal.
  if new.status = 'released' then
    select * into v_c from public.contributions c where c.id = new.released_contribution_id;
    if not found or v_c.kind <> 'withdrawal' or v_c.status <> 'verified'
       or v_c.reverses_contribution_id is not null or v_c.member_id <> new.member_id
       or v_c.amount_centavos <> new.released_amount_centavos then
      raise exception 'released_contribution_id must be the verified savings withdrawal of this '
        'member for exactly the released amount' using errcode = '23514';
    end if;
  elsif new.released_amount_centavos is not null or new.released_contribution_id is not null then
    raise exception 'released fields can only be set when the request is released'
      using errcode = '23514';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create trigger withdrawal_requests_before_update
  before update on public.withdrawal_requests
  for each row execute function public.withdrawal_requests_before_update();

create function public.withdrawal_requests_no_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'withdrawal requests cannot be deleted (cancel or reject instead)'
    using errcode = '42501';
end;
$$;

create trigger withdrawal_requests_no_delete
  before delete on public.withdrawal_requests
  for each row execute function public.withdrawal_requests_no_delete();

create trigger withdrawal_requests_no_truncate
  before truncate on public.withdrawal_requests
  for each statement execute function public.withdrawal_requests_no_delete();

-- ---------------------------------------------------------------------------
-- RLS + privileges + audit
-- ---------------------------------------------------------------------------
alter table public.withdrawal_requests enable row level security;

create policy withdrawal_requests_select on public.withdrawal_requests
  for select to authenticated
  using (
    (select public.is_admin())
    or member_id = (select public.current_member_id())
  );

revoke all on table public.withdrawal_requests from public, anon, authenticated, service_role;
grant select on table public.withdrawal_requests to authenticated;
revoke all on sequence public.withdrawal_request_code_seq
  from public, anon, authenticated, service_role;

select audit.attach('public.withdrawal_requests');

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
-- Savings available for one request: verified savings minus the approved-not-released amounts of
-- the member's OTHER requests (see header).
create function public.withdrawal_request_available_centavos(
  p_member_id uuid,
  p_exclude_request uuid default null
)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select public.member_savings_centavos(p_member_id)
       - coalesce((
           select sum(r.approved_amount_centavos)::numeric
             from public.withdrawal_requests r
            where r.member_id = p_member_id
              and r.status = 'approved'
              and r.id is distinct from p_exclude_request), 0);
$$;

comment on function public.withdrawal_request_available_centavos(uuid, uuid) is
  'INTERNAL. D32 available savings for a request: member_savings_centavos − Σ approved amounts of '
  'the member''s other approved-not-released requests.';

-- Locks and returns a request for an admin action (unknown id → 22023).
create function public.withdrawal_request_lock_admin(p_id uuid)
returns public.withdrawal_requests
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'only administrators can review withdrawal requests' using errcode = '42501';
  end if;
  if p_id is null then
    raise exception 'withdrawal request is required' using errcode = '22004';
  end if;
  select * into v_r from public.withdrawal_requests r where r.id = p_id for update;
  if not found then
    raise exception 'withdrawal request not found' using errcode = '22023';
  end if;
  return v_r;
end;
$$;

-- Locks and returns the caller's OWN request (another member's id = unknown id → 42501).
create function public.withdrawal_request_lock_own(p_id uuid)
returns public.withdrawal_requests
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := public.current_member_id();
  v_r public.withdrawal_requests%rowtype;
begin
  if auth.uid() is null or v_member is null then
    raise exception 'only members can manage their withdrawal requests' using errcode = '42501';
  end if;
  select * into v_r from public.withdrawal_requests r
   where r.id = p_id and r.member_id = v_member
     for update;
  if not found then
    raise exception 'withdrawal request not found' using errcode = '42501';
  end if;
  return v_r;
end;
$$;

-- Locks the member row (serialises balance checks with post_verified_contribution).
create function public.withdrawal_request_lock_member(p_member_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform 1 from public.members m where m.id = p_member_id for no key update;
end;
$$;

create function public.withdrawal_request_check_amount(p_amount bigint, p_what text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_amount is null then
    raise exception '% is required', p_what using errcode = '22004';
  end if;
  if p_amount <= 0 then
    raise exception '% must be greater than zero', p_what using errcode = '22023';
  end if;
  if p_amount > 100000000000000 then
    raise exception '% exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)',
      p_what using errcode = '22023';
  end if;
end;
$$;

create function public.withdrawal_request_check_text(p_text text, p_what text, p_required boolean)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := public.payment_review_remarks(p_text);
begin
  if v is null and p_required then
    raise exception '% is required', p_what using errcode = '22023';
  end if;
  if char_length(v) > 1000 then
    raise exception '% must be at most 1000 characters', p_what using errcode = '22023';
  end if;
  return v;
end;
$$;

-- Validates an amount to approve / modify to against the available savings.
create function public.withdrawal_request_check_available(
  p_r public.withdrawal_requests,
  p_amount bigint,
  p_action text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_savings numeric;
  v_available numeric;
begin
  perform public.withdrawal_request_lock_member(p_r.member_id);
  v_savings := public.member_savings_centavos(p_r.member_id);
  v_available := public.withdrawal_request_available_centavos(p_r.member_id, p_r.id);
  if p_amount::numeric > v_available then
    raise exception 'cannot %: % centavos exceeds the member''s available savings of % centavos '
      '(savings % centavos minus % centavos already approved on other requests and awaiting '
      'release)', p_action, p_amount, greatest(v_available, 0), v_savings,
      v_savings - v_available
      using errcode = '22023';
  end if;
end;
$$;

revoke execute on function
  public.withdrawal_requests_before_insert(),
  public.withdrawal_requests_before_update(),
  public.withdrawal_requests_no_delete(),
  public.withdrawal_request_available_centavos(uuid, uuid),
  public.withdrawal_request_lock_admin(uuid),
  public.withdrawal_request_lock_own(uuid),
  public.withdrawal_request_lock_member(uuid),
  public.withdrawal_request_check_amount(bigint, text),
  public.withdrawal_request_check_text(text, text, boolean),
  public.withdrawal_request_check_available(public.withdrawal_requests, bigint, text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Member RPCs
-- ---------------------------------------------------------------------------
create function public.submit_withdrawal_request(
  p_amount_centavos bigint,
  p_requested_release_date date default null,
  p_reason text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_member uuid := public.current_member_id();
  v_reason text;
  v_r public.withdrawal_requests%rowtype;
  v_amount text;
begin
  if v_uid is null or v_member is null then
    raise exception 'only members can request withdrawals' using errcode = '42501';
  end if;
  perform public.withdrawal_request_check_amount(p_amount_centavos, 'requested amount');
  v_reason := public.withdrawal_request_check_text(p_reason, 'reason', false);
  if p_requested_release_date is not null
     and p_requested_release_date < public.manila_today() then
    raise exception 'the requested release date % is in the past (today is %, Asia/Manila)',
      p_requested_release_date, public.manila_today() using errcode = '22023';
  end if;
  -- D32: no check against available savings here — any amount may be requested.
  -- D13: inactive / suspended members may request withdrawals.

  insert into public.withdrawal_requests (
    member_id, requested_by, requested_amount_centavos, requested_release_date, member_reason
  ) values (
    v_member, v_uid, p_amount_centavos, p_requested_release_date, v_reason
  )
  returning * into v_r;

  v_amount := public.notification_peso(v_r.requested_amount_centavos);
  perform public.notify_admins('withdrawals', 'action',
    'withdrawal_request_submitted:' || v_r.id,
    'Withdrawal request awaiting approval',
    format('%s requested a savings withdrawal of %s (%s)%s. Review and approve, approve a '
           'different amount, reject, or request more information.',
      public.notification_member_label(v_member), v_amount, v_r.code,
      case when v_r.requested_release_date is not null
           then ', preferred release date ' || public.notification_date(v_r.requested_release_date)
           else '' end),
    'withdrawal_request', v_r.id, v_r.code, '/admin/withdrawal-requests', 'Pending approval');
  perform public.notify_member(v_member, 'withdrawals', 'info',
    'withdrawal_request_submitted:' || v_r.id,
    'Withdrawal request submitted',
    format('Your withdrawal request %s for %s was received and is pending review. Nothing has '
           'been deducted from your savings.', v_r.code, v_amount),
    'withdrawal_request', v_r.id, v_r.code, '/portal/withdrawals', 'Pending');
  return v_r.id;
end;
$$;

comment on function public.submit_withdrawal_request(bigint, date, text) is
  'Members only (own member record). D32: requests any amount (never blocked for exceeding '
  'savings); no balance effect. D13: inactive/suspended members may request.';

create function public.respond_withdrawal_request(p_id uuid, p_response text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype := public.withdrawal_request_lock_own(p_id);
  v_text text := public.withdrawal_request_check_text(p_response, 'response', true);
begin
  if v_r.status <> 'needs_info' then
    raise exception 'withdrawal request % is %: only a request awaiting more information can be '
      'answered', v_r.code, v_r.status using errcode = '22023';
  end if;
  update public.withdrawal_requests
     set status = 'pending', member_response = v_text, responded_at = now()
   where id = v_r.id;
  perform public.notify_admins('withdrawals', 'action',
    'withdrawal_request_responded:' || v_r.id || '.' || v_r.info_round,
    'Member responded to an information request',
    format('%s answered your question on withdrawal request %s (%s requested): "%s". The '
           'request is pending approval again.',
      public.notification_member_label(v_r.member_id), v_r.code,
      public.notification_peso(v_r.requested_amount_centavos), left(v_text, 500)),
    'withdrawal_request', v_r.id, v_r.code, '/admin/withdrawal-requests', 'Pending approval');
end;
$$;

create function public.cancel_withdrawal_request(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype := public.withdrawal_request_lock_own(p_id);
begin
  if v_r.status not in ('pending', 'needs_info') then
    raise exception 'withdrawal request % is %: only pending requests can be cancelled',
      v_r.code, v_r.status using errcode = '22023';
  end if;
  update public.withdrawal_requests
     set status = 'cancelled', cancelled_at = now()
   where id = v_r.id;
  perform public.notify_admins('withdrawals', 'info',
    'withdrawal_request_cancelled:' || v_r.id,
    'Withdrawal request cancelled',
    format('%s cancelled withdrawal request %s (%s). No action needed.',
      public.notification_member_label(v_r.member_id), v_r.code,
      public.notification_peso(v_r.requested_amount_centavos)),
    'withdrawal_request', v_r.id, v_r.code, '/admin/withdrawal-requests', 'Cancelled');
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin RPCs
-- ---------------------------------------------------------------------------
-- Notifications shared by approval and modification.
create function public.withdrawal_request_notify_approved(p_id uuid, p_previous bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype;
  v_key text;
  v_approved text;
begin
  select * into v_r from public.withdrawal_requests r where r.id = p_id;
  v_key := 'withdrawal_approved:' || v_r.id || '.' || v_r.approval_version;
  v_approved := public.notification_peso(v_r.approved_amount_centavos);
  perform public.notify_member(v_r.member_id, 'withdrawals', 'info', v_key,
    case when p_previous is null then 'Withdrawal request approved'
         else 'Approved withdrawal amount changed' end,
    format('Your withdrawal request %s was approved for %s%s%s. Nothing has been deducted from '
           'your savings yet — the amount is deducted only when the withdrawal is released.',
      v_r.code, v_approved,
      case when p_previous is not null
           then format(' (previously approved: %s)', public.notification_peso(p_previous))
           else '' end,
      case when v_r.approved_amount_centavos <> v_r.requested_amount_centavos
           then format('; you requested %s — reason: %s',
                  public.notification_peso(v_r.requested_amount_centavos),
                  coalesce(v_r.decision_reason, 'not given'))
           else '' end),
    'withdrawal_request', v_r.id, v_r.code, '/portal/withdrawals', 'Approved – awaiting release');
  perform public.notify_admins('withdrawals', 'action', v_key,
    'Approved withdrawal awaiting release',
    format('Withdrawal request %s of %s is approved for %s%s and awaits release.',
      v_r.code, public.notification_member_label(v_r.member_id), v_approved,
      case when v_r.self_approved then ' (self-approved)' else '' end),
    'withdrawal_request', v_r.id, v_r.code, '/admin/withdrawal-requests', 'Awaiting release');
end;
$$;

revoke execute on function public.withdrawal_request_notify_approved(uuid, bigint)
  from public, anon, authenticated, service_role;

create function public.approve_withdrawal_request(
  p_id uuid,
  p_approved_amount_centavos bigint,
  p_reason text default null
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype := public.withdrawal_request_lock_admin(p_id);
  v_reason text := public.withdrawal_request_check_text(p_reason, 'reason', false);
begin
  if v_r.status not in ('pending', 'needs_info') then
    raise exception 'withdrawal request % is %: only pending requests can be approved',
      v_r.code, v_r.status using errcode = '22023';
  end if;
  perform public.withdrawal_request_check_amount(p_approved_amount_centavos, 'approved amount');
  if p_approved_amount_centavos <> v_r.requested_amount_centavos and v_reason is null then
    raise exception 'a reason is required when the approved amount differs from the requested '
      'amount' using errcode = '22023';
  end if;
  -- D37: approving while the information request is unanswered needs a documented reason (the
  -- unanswered info_request stays on the record and in the audit history).
  if v_r.status = 'needs_info' and v_reason is null then
    raise exception 'a documented reason is required to approve a request that is still '
      'awaiting the member''s information' using errcode = '22023';
  end if;
  perform public.withdrawal_request_check_available(v_r, p_approved_amount_centavos, 'approve');

  update public.withdrawal_requests
     set status = 'approved',
         approved_amount_centavos = p_approved_amount_centavos,
         approved_by = auth.uid(),
         approved_at = now(),
         approval_version = approval_version + 1,
         decision_reason = v_reason,
         self_approved = self_approved or public.profile_is_borrower(auth.uid(), v_r.member_id)
   where id = v_r.id;
  perform public.withdrawal_request_notify_approved(v_r.id, null);
end;
$$;

comment on function public.approve_withdrawal_request(uuid, bigint, text) is
  'Admins only. D32: approves the full or a different amount (reason required if different); the '
  'amount must be ≤ available savings (savings − other approved-not-released requests). No '
  'balance effect. D18 self flag.';

create function public.modify_approved_withdrawal(
  p_id uuid,
  p_new_approved_amount_centavos bigint,
  p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype := public.withdrawal_request_lock_admin(p_id);
  v_reason text := public.withdrawal_request_check_text(p_reason, 'reason', true);
begin
  if v_r.status <> 'approved' then
    raise exception 'withdrawal request % is %: only an approved request can be modified',
      v_r.code, v_r.status using errcode = '22023';
  end if;
  perform public.withdrawal_request_check_amount(p_new_approved_amount_centavos,
    'new approved amount');
  if p_new_approved_amount_centavos = v_r.approved_amount_centavos then
    raise exception 'the new approved amount equals the current approved amount'
      using errcode = '22023';
  end if;
  perform public.withdrawal_request_check_available(v_r, p_new_approved_amount_centavos,
    'modify the approved amount');

  update public.withdrawal_requests
     set approved_amount_centavos = p_new_approved_amount_centavos,
         approved_by = auth.uid(),
         approved_at = now(),
         approval_version = approval_version + 1,
         decision_reason = v_reason,
         self_approved = self_approved or public.profile_is_borrower(auth.uid(), v_r.member_id)
   where id = v_r.id;
  perform public.withdrawal_request_notify_approved(v_r.id, v_r.approved_amount_centavos);
end;
$$;

comment on function public.modify_approved_withdrawal(uuid, bigint, text) is
  'Admins only. D32: changes the approved (maximum) amount of an approved request; reason '
  'required; same available-savings validation; audited old → new. No balance effect.';

create function public.request_withdrawal_info(p_id uuid, p_message text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype := public.withdrawal_request_lock_admin(p_id);
  v_text text := public.withdrawal_request_check_text(p_message, 'message', true);
begin
  if v_r.status <> 'pending' then
    raise exception 'withdrawal request % is %: more information can only be requested on a '
      'pending request', v_r.code, v_r.status using errcode = '22023';
  end if;
  update public.withdrawal_requests
     set status = 'needs_info', info_request = v_text, info_requested_by = auth.uid(),
         info_requested_at = now(), info_round = info_round + 1
   where id = v_r.id;
  perform public.notify_member(v_r.member_id, 'withdrawals', 'action',
    'withdrawal_info_requested:' || v_r.id || '.' || (v_r.info_round + 1),
    'More information needed for your withdrawal request',
    format('Please answer this question about withdrawal request %s (%s): "%s". Your request '
           'stays pending until you respond. Nothing has been deducted from your savings.',
      v_r.code, public.notification_peso(v_r.requested_amount_centavos), left(v_text, 500)),
    'withdrawal_request', v_r.id, v_r.code, '/portal/withdrawals', 'Needs information');
end;
$$;

create function public.reject_withdrawal_request(p_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype := public.withdrawal_request_lock_admin(p_id);
  v_reason text := public.withdrawal_request_check_text(p_reason, 'rejection reason', true);
begin
  if v_r.status not in ('pending', 'needs_info', 'approved') then
    raise exception 'withdrawal request % is %: it can no longer be rejected', v_r.code, v_r.status
      using errcode = '22023';
  end if;
  update public.withdrawal_requests
     set status = 'rejected', rejection_reason = v_reason, rejected_by = auth.uid(),
         rejected_at = now()
   where id = v_r.id;
  perform public.notify_member(v_r.member_id, 'withdrawals', 'info',
    'withdrawal_rejected:' || v_r.id,
    'Withdrawal request rejected',
    format('Your withdrawal request %s for %s was rejected. Reason: %s. Nothing was deducted '
           'from your savings.',
      v_r.code, public.notification_peso(v_r.requested_amount_centavos), left(v_reason, 500)),
    'withdrawal_request', v_r.id, v_r.code, '/portal/withdrawals', 'Rejected');
end;
$$;

create function public.release_withdrawal_request(
  p_id uuid,
  p_released_amount_centavos bigint,
  p_release_date date,
  p_payment_method public.payment_method,
  p_account_id uuid,
  p_reference_no text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_r public.withdrawal_requests%rowtype := public.withdrawal_request_lock_admin(p_id);
  v_contribution uuid;
  v_ref text := nullif(btrim(p_reference_no), '');
  v_remaining numeric;
  v_code text;
begin
  if v_r.status = 'released' then
    raise exception 'withdrawal request % was already released', v_r.code using errcode = '22023';
  end if;
  if v_r.status <> 'approved' then
    raise exception 'withdrawal request % is %: only an approved request can be released',
      v_r.code, v_r.status using errcode = '22023';
  end if;
  perform public.withdrawal_request_check_amount(p_released_amount_centavos, 'released amount');
  -- D32: Released ≤ Approved, always. No override.
  if p_released_amount_centavos > v_r.approved_amount_centavos then
    raise exception 'released amount % centavos exceeds the approved amount of % centavos '
      '(Released ≤ Approved; modify the approved amount first)',
      p_released_amount_centavos, v_r.approved_amount_centavos
      using errcode = '23514';
  end if;
  if p_release_date is null or p_payment_method is null or p_account_id is null then
    raise exception 'release date, payment method and fund location are required'
      using errcode = '22004';
  end if;
  -- D26: the actual date the money moves, never in the future (Manila).
  if public.is_future_manila(p_release_date) then
    raise exception 'future-dated actual transactions are not allowed: the withdrawal release '
      'date % is after today (%, Asia/Manila)', p_release_date, public.manila_today()
      using errcode = '22023';
  end if;
  if p_release_date < (v_r.approved_at at time zone 'Asia/Manila')::date then
    raise exception 'the release date % is before the approval date %', p_release_date,
      (v_r.approved_at at time zone 'Asia/Manila')::date using errcode = '22023';
  end if;
  if v_ref is not null and char_length(v_ref) > 100 then
    raise exception 'reference number must be at most 100 characters' using errcode = '22023';
  end if;
  -- Re-validate the savings now (they may have dropped since approval).
  perform public.withdrawal_request_check_available(v_r, p_released_amount_centavos, 'release');

  -- The real withdrawal through the shared posting path (D9, D12, D13, D25, D26), same transaction.
  v_contribution := public.post_verified_contribution(
    auth.uid(), v_r.member_id, p_release_date, p_released_amount_centavos, p_payment_method,
    p_account_id, v_ref, 'Release of withdrawal request ' || v_r.code, 'withdrawal',
    'request ' || v_r.code
  );

  update public.withdrawal_requests
     set status = 'released',
         released_amount_centavos = p_released_amount_centavos,
         released_on = p_release_date,
         released_contribution_id = v_contribution,
         released_by = auth.uid(),
         released_at = now(),
         self_approved = self_approved or public.profile_is_borrower(auth.uid(), v_r.member_id)
   where id = v_r.id;

  v_remaining := public.member_savings_centavos(v_r.member_id);
  select c.contribution_code into v_code from public.contributions c where c.id = v_contribution;
  perform public.notify_member(v_r.member_id, 'withdrawals', 'info',
    'withdrawal_released:' || v_r.id,
    'Withdrawal released',
    format('%s from withdrawal request %s was released to you on %s (transaction %s%s). '
           'Remaining savings: %s.',
      public.notification_peso(p_released_amount_centavos), v_r.code,
      public.notification_date(p_release_date), v_code,
      coalesce(', reference ' || v_ref, ''), public.notification_peso(v_remaining)),
    'withdrawal_request', v_r.id, v_r.code, '/portal/withdrawals', 'Released');
  return v_contribution;
end;
$$;

comment on function public.release_withdrawal_request(uuid, bigint, date, public.payment_method,
  uuid, text) is
  'Admins only. D32: releases an approved request — released ≤ approved (23514), release date ≤ '
  'Manila today (D26), savings re-validated — posting the real withdrawal through '
  'post_verified_contribution in the same transaction. Returns the contribution id.';

-- Admin list with available savings and the exceeds-available flag (money as exact text).
create function public.withdrawal_request_queue(
  p_status public.withdrawal_request_status default null,
  p_member_id uuid default null
)
returns table (
  id uuid,
  code text,
  member_id uuid,
  member_code text,
  member_name text,
  member_status public.member_status,
  requested_by uuid,
  requested_amount_centavos text,
  requested_release_date date,
  member_reason text,
  status public.withdrawal_request_status,
  approved_amount_centavos text,
  approved_by uuid,
  approved_at timestamptz,
  approval_version integer,
  decision_reason text,
  self_approved boolean,
  rejection_reason text,
  info_request text,
  member_response text,
  released_amount_centavos text,
  released_on date,
  released_contribution_id uuid,
  released_contribution_code text,
  released_reference_no text,
  released_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  savings_centavos text,
  reserved_by_others_centavos text,
  available_centavos text,
  exceeds_available boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'only administrators can list withdrawal requests' using errcode = '42501';
  end if;
  return query
  select r.id, r.code, r.member_id, m.member_code, m.full_name, m.status, r.requested_by,
         r.requested_amount_centavos::text, r.requested_release_date, r.member_reason, r.status,
         r.approved_amount_centavos::text, r.approved_by, r.approved_at, r.approval_version,
         r.decision_reason, r.self_approved, r.rejection_reason, r.info_request,
         r.member_response, r.released_amount_centavos::text, r.released_on,
         r.released_contribution_id, c.contribution_code, c.reference_no, r.released_at,
         r.created_at, r.updated_at,
         s.savings::text, (s.savings - a.available)::text, a.available::text,
         r.status in ('pending', 'needs_info', 'approved')
           and coalesce(r.approved_amount_centavos, r.requested_amount_centavos)::numeric
               > a.available
    from public.withdrawal_requests r
    join public.members m on m.id = r.member_id
    left join public.contributions c on c.id = r.released_contribution_id
    cross join lateral (select public.member_savings_centavos(r.member_id) as savings) s
    cross join lateral (
      select public.withdrawal_request_available_centavos(r.member_id, r.id) as available) a
   where (p_status is null or r.status = p_status)
     and (p_member_id is null or r.member_id = p_member_id)
   order by case r.status when 'pending' then 0 when 'approved' then 1 when 'needs_info' then 2
                          else 3 end,
            r.created_at desc;
end;
$$;

comment on function public.withdrawal_request_queue(public.withdrawal_request_status, uuid) is
  'Admins only. Withdrawal requests with the three amounts, current savings, the amounts other '
  'approved requests reserve, available savings for this request and exceeds_available (the '
  'open amount — approved, else requested — is above it). Money columns are exact text.';

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function
  public.submit_withdrawal_request(bigint, date, text),
  public.respond_withdrawal_request(uuid, text),
  public.cancel_withdrawal_request(uuid),
  public.approve_withdrawal_request(uuid, bigint, text),
  public.modify_approved_withdrawal(uuid, bigint, text),
  public.request_withdrawal_info(uuid, text),
  public.reject_withdrawal_request(uuid, text),
  public.release_withdrawal_request(uuid, bigint, date, public.payment_method, uuid, text),
  public.withdrawal_request_queue(public.withdrawal_request_status, uuid)
  from public, anon, service_role;
grant execute on function
  public.submit_withdrawal_request(bigint, date, text),
  public.respond_withdrawal_request(uuid, text),
  public.cancel_withdrawal_request(uuid),
  public.approve_withdrawal_request(uuid, bigint, text),
  public.modify_approved_withdrawal(uuid, bigint, text),
  public.request_withdrawal_info(uuid, text),
  public.reject_withdrawal_request(uuid, text),
  public.release_withdrawal_request(uuid, bigint, date, public.payment_method, uuid, text),
  public.withdrawal_request_queue(public.withdrawal_request_status, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- D36 · Reservations also limit direct admin withdrawals
-- ---------------------------------------------------------------------------
-- Available Savings = Actual Savings − Pending Approved Withdrawal Reservations (approved, not yet
-- released requests) − other holds (none yet). A savings withdrawal recorded OUTSIDE the request
-- workflow (record_contribution kind 'withdrawal', or an adjust_contribution replacement of a
-- withdrawal) may not consume reserved amounts. The request release path
-- (release_withdrawal_request → post_verified_contribution) is not routed through this guard; it
-- checks its own available amount excluding its own reservation.
-- When the member has no reservation the guard does nothing, so the existing D9 check and its
-- message in post_verified_contribution are unchanged.
create function public.withdrawal_reservation_guard(p_member_id uuid, p_amount_centavos bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_savings numeric;
  v_reserved numeric;
begin
  if p_member_id is null or p_amount_centavos is null then
    return;  -- post_verified_contribution reports missing arguments
  end if;
  perform public.withdrawal_request_lock_member(p_member_id);
  v_reserved := coalesce((
    select sum(r.approved_amount_centavos)::numeric
      from public.withdrawal_requests r
     where r.member_id = p_member_id and r.status = 'approved'), 0);
  if v_reserved = 0 then
    return;
  end if;
  v_savings := public.member_savings_centavos(p_member_id);
  if p_amount_centavos::numeric > v_savings - v_reserved then
    raise exception 'withdrawal of % centavos exceeds the member''s available savings of % '
      'centavos (savings % centavos minus % centavos Pending Approved Withdrawal reserved for '
      'approved requests awaiting release)', p_amount_centavos,
      greatest(v_savings - v_reserved, 0), v_savings, v_reserved
      using errcode = '22023';
  end if;
end;
$$;

revoke execute on function public.withdrawal_reservation_guard(uuid, bigint)
  from public, anon, authenticated, service_role;

-- record_contribution: body copied verbatim from 20261129104738_transaction_date_policy.sql; only
-- the D36 reservation guard for withdrawals is added (signature, grants, comment unchanged).
create or replace function public.record_contribution(
  p_member_id uuid,
  p_txn_date date,
  p_amount_centavos bigint,
  p_payment_method public.payment_method,
  p_account_id uuid,
  p_reference_no text default null,
  p_remarks text default null,
  p_kind public.contribution_kind default 'contribution'
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can record contributions' using errcode = '42501';
  end if;
  if p_txn_date is not null and public.is_future_manila(p_txn_date) then
    raise exception 'future-dated actual transactions are not allowed: the % date % is after '
      'today (%, Asia/Manila)',
      case coalesce(p_kind, 'contribution') when 'withdrawal' then 'withdrawal release'
                                            else 'receipt' end,
      p_txn_date, public.manila_today()
      using errcode = '22023';
  end if;
  -- S37c · D36: a direct withdrawal cannot consume Pending Approved Withdrawal reservations.
  if coalesce(p_kind, 'contribution') = 'withdrawal' then
    perform public.withdrawal_reservation_guard(p_member_id, p_amount_centavos);
  end if;
  return public.post_verified_contribution(
    auth.uid(), p_member_id, p_txn_date, p_amount_centavos, p_payment_method, p_account_id,
    p_reference_no, p_remarks, p_kind, null
  );
end;
$$;

-- adjust_contribution: body copied verbatim from 20261129190000_notifications.sql; only the D36
-- reservation guard for a withdrawal replacement is added (after the reversal restored the
-- original amount, before the replacement posts).
create or replace function public.adjust_contribution(
  p_contribution_id uuid,
  p_new_amount_centavos bigint,
  p_new_account_id uuid,
  p_new_txn_date date,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := public.payment_review_remarks(p_reason);
  v_orig public.contributions%rowtype;
  v_reversal_id uuid;
  v_reversal_code text;
  v_new_id uuid;
begin
  if not public.is_admin() then
    raise exception 'only administrators can adjust contributions' using errcode = '42501';
  end if;
  if p_new_amount_centavos is null or p_new_account_id is null or p_new_txn_date is null then
    raise exception 'new amount, fund location and date are required' using errcode = '22004';
  end if;
  -- D26: checked before the reversal so nothing is attempted with a future replacement date.
  if public.is_future_manila(p_new_txn_date) then
    raise exception 'future-dated actual transactions are not allowed: the new date % is after '
      'today (%, Asia/Manila)', p_new_txn_date, public.manila_today()
      using errcode = '22023';
  end if;

  -- S37a/D33: notification marker (transaction-local; read only by contributions_notify).
  perform set_config('app.notify_adjust', p_contribution_id::text, true);

  -- 1) Reverse the original (locks it; all reversal checks apply).
  v_reversal_id := public.reverse_contribution_internal(v_uid, p_contribution_id, p_reason);

  select * into v_orig from public.contributions c where c.id = p_contribution_id;
  select c.contribution_code into v_reversal_code
    from public.contributions c where c.id = v_reversal_id;

  -- S37c · D36: a replacement withdrawal cannot consume Pending Approved Withdrawal reservations.
  if v_orig.kind = 'withdrawal' then
    perform public.withdrawal_reservation_guard(v_orig.member_id, p_new_amount_centavos);
  end if;

  -- 2) The replacement through the shared posting path (D9/D12/D13 for its kind apply).
  v_new_id := public.post_verified_contribution(
    v_uid,
    v_orig.member_id,
    p_new_txn_date,
    p_new_amount_centavos,
    v_orig.payment_method,
    p_new_account_id,
    v_orig.reference_no,
    left('Adjustment of ' || v_orig.contribution_code || ' (reversed by ' || v_reversal_code
      || '): ' || v_reason, 500),
    v_orig.kind,
    'adjustment of ' || v_orig.contribution_code
  );
  perform set_config('app.notify_adjust', '', true);
  return v_new_id;
end;
$$;
