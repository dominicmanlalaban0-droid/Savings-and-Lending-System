-- S37a · In-app notifications core & event alerts (owner decisions D28, D29; D18, D22, D24, D26, D27).
--
-- One notification store for the admin and member bells / inboxes. In-app only (D28).
-- Notifications are INFORMATIONAL ONLY: nothing in this migration approves, posts, disburses or
-- changes any financial row. Every function below writes to public.notifications and nothing
-- else (pgTAP proves it twice: a static check of the function sources and a before/after
-- snapshot of every balance/total).
--
--   * public.notifications — one row per (recipient profile, event). `event_key` identifies the
--     business event (e.g. `payment_submitted:<submission id>`); unique (recipient_profile_id,
--     event_key) de-duplicates, and every insert is `on conflict do nothing`, so re-raising the
--     same event never duplicates. Columns: audience (app_role: admin | member), category,
--     severity (critical | action | info — enum order = display priority), title, body,
--     entity_type / entity_id / entity_ref (human code such as PS-000012, LN-000003), link_path
--     (an in-app path of the recipient's own area: /admin/… or /portal/…), status_label (current
--     status at the time of the event, e.g. "Pending verification"), created_at, read_at, and the
--     generated is_unread (sort key: unread first).
--
--   * Security: RLS — a signed-in user SELECTs only rows addressed to their own profile
--     (recipient_profile_id = auth.uid()); admins therefore see admin notifications addressed to
--     them, and an admin's separate member account (D18) sees its own member notifications.
--     anon: nothing. No API role holds INSERT / UPDATE / DELETE / TRUNCATE. The ONLY write an
--     API caller can make is setting read_at on their own rows, through
--       mark_notification_read(p_notification_id)
--       mark_all_notifications_read(p_category default null)
--     (SECURITY DEFINER, search_path ''). A BEFORE UPDATE guard (every role, owner included)
--     allows nothing but read_at null → timestamp; a BEFORE DELETE guard allows a delete only as
--     the cascade of the recipient's profile being removed; TRUNCATE is refused.
--
--   * Writers (internal; EXECUTE revoked from public, anon, authenticated, service_role):
--       notify(recipient, audience, category, severity, event_key, title, body, …)
--       notify_admins(…)   — fan-out: every ACTIVE admin profile (role admin, auth user not
--                            deleted and not banned) gets its own row.
--       notify_member(member_id, …) — the member-role profile linked to the member (none →
--                            silently skipped).
--     Trigger functions are SECURITY DEFINER with search_path '' (S32-FIX lesson): several fire
--     under API roles (anon inserts membership applications, admins update members directly,
--     GoTrue's supabase_auth_admin updates auth.users) and they call the revoked helpers above.
--
--   * Atomicity (decision): notifications are written IN THE SAME TRANSACTION as the event that
--     raises them. A failure would roll the event back, so the trigger functions are written to
--     never raise on missing optional data: every lookup is optional, text is built with
--     coalesce/format (null-safe), lengths are truncated, a link that does not match the
--     recipient's area is dropped, a recipient without a profile is skipped. Duplicate events are
--     absorbed by `on conflict do nothing`.
--
--   * Audit (decision): audit.attach() is applied, then narrowed to AFTER INSERT. Inserts are
--     audited (who/what event created each notification). Read flags (read_at) are personal UI
--     state, not business data: auditing them would add one audit row per notification on every
--     "mark all read" and drown the business audit trail, so UPDATEs are not audited. Deletes
--     only happen as a profile cascade (the profile delete itself is audited).
--
-- D29 events wired (trigger → recipients):
--   membership_applications  INSERT pending        → admins  (membership, action)
--                            pending → approved    → the new member account (membership, info)
--                            pending → rejected    → NOT WIRED: a rejected applicant has no
--                                                    account / profile to notify.
--   contribution_payment_submissions
--                            INSERT                → admins (contributions, action: awaiting
--                                                    verification) + member (received; pending,
--                                                    not yet counted)
--                            pending → verified    → admins (info) + member (verified & posted)
--                            pending → rejected    → admins (info, + reason) + member (action,
--                                                    + reason)
--   contributions (AFTER INSERT, after contributions_allocate_schedule; verified rows)
--                            not from a payment confirmation → member "contribution posted"
--                            (a confirmation's member is told by the verified notice above,
--                            which shows the posted receipt date chosen by the admin). The
--                            confirmation path is recognised by a transaction-local marker
--                            (app.notify_submission) that verify_payment_submission sets — no
--                            text parsing (that function is create-or-replaced below with only
--                            the marker lines added).
--                            D33 corrections → member "Contribution corrected / reversed"
--                            (event key contribution_corrected:<original id>):
--                              reverse_contribution → original amount + code, reversal code,
--                                corrected amount "none", reason;
--                              adjust_contribution (marker app.notify_adjust) → ONE notice from
--                                the replacement insert naming original, reversal and
--                                replacement codes/amounts and the reason. The replacement gets
--                                no separate "contribution posted" / D27 notice, so it never
--                                looks like a fresh, unexplained deposit.
--                            D27 allocation outcome → member (event key
--                            contribution_schedule:<contribution id>): every schedule item the
--                            payment touched is described strictly by its OFFICIAL status
--                            (contribution_schedule_item_details.status, evaluated after
--                            allocation, stated "as of" Manila today): paid_in_advance → "Paid in
--                            Advance", paid → "paid", partially_paid → applied + still due + grace
--                            end, overdue → applied + "grace period has ended; it can no longer be
--                            paid" (never "still due"), unpaid → applied + still due before grace
--                            end. Status label = those official statuses. Not sent when every
--                            touched item is plainly "paid" (the posted / verified notice covers
--                            it).
--                            Late notice (definition — OWNER TO CONFIRM): the schedule item
--                            immediately before the first item a payment landed on had its grace
--                            period expire unpaid (not fully allocated) before the payment's
--                            receipt date → "applied to the next eligible schedule"; that item
--                            stays Unpaid/Overdue and can no longer be paid. Sent at most ONCE
--                            per missed item (event key contribution_late_allocated:<item id>).
--                            D33 notices also say that the original's schedule allocations were
--                            reversed and items re-evaluated (so an older "Advance payment
--                            applied" notice reads as superseded); a reversed WITHDRAWAL says the
--                            amount is back in the member's savings.
--                            Withdrawals (other than D33 corrections): not notified here (S37c).
--   loans                    INSERT pending        → admins (loans, action: new application)
--                                                    + member (application submitted)
--                            pending → approved    → admins (action: awaiting disbursement)
--                                                    + member (approved, not yet released)
--                            pending → rejected    → member (+ reason)
--                            approved → released   → member (disbursement confirmation)
--   loan_repayment_submissions
--                            INSERT                → admins (action: awaiting verification)
--                                                    + member (received; balance unchanged)
--                            pending → rejected    → member (action, + reason)
--   repayment_allocations    INSERT                → member: repayment verified & posted with
--                                                    interest/principal paid and the updated
--                                                    outstanding principal and unpaid interest
--                                                    (covers record_loan_repayment and verified
--                                                    confirmations — both post through here)
--   profit_share_runs        INSERT preliminary    → admins (profit_sharing, action: calculated,
--                                                    awaiting review)
--                            preliminary → approved → admins (action: "Approved – Ready to Post";
--                                                    nothing credited yet — D24)
--                            approved → posted     → admins (info: posted)
--   profit_share_credits     INSERT original       → member (credited: amount, period/year,
--                                                    credit code)
--   auth.users               encrypted_password changed → that user (account: password changed)
--   members                  status changed        → the member account (account status)
--
-- Not wired here (no source data yet / later slices): scheduled reminders, grace / overdue
-- notices and dashboard reminders (S37b — need a daily job), withdrawal requests (S37c — no
-- request table yet), financial/system alerts (S37d), "new login / suspicious activity" (auth
-- sign-in events are not exposed to the database), profit-share "distribution announcement"
-- before posting (no announcement event exists; members are notified when credited).

-- ---------------------------------------------------------------------------
-- Types + table
-- ---------------------------------------------------------------------------
create type public.notification_category as enum (
  'membership', 'contributions', 'loans', 'withdrawals', 'profit_sharing', 'schedules',
  'financial', 'system', 'account'
);
-- Declaration order is the display priority: critical, then action, then info.
create type public.notification_severity as enum ('critical', 'action', 'info');

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_profile_id uuid not null references public.profiles (id) on delete cascade,
  audience public.app_role not null,
  category public.notification_category not null,
  severity public.notification_severity not null,
  event_key text not null
    constraint notifications_event_key_valid
      check (event_key ~ '^[a-z_]+:[^[:space:]]+$' and char_length(event_key) <= 200),
  title text not null
    constraint notifications_title_valid
      check (title ~ '[^[:space:]]' and char_length(title) <= 200),
  body text not null default ''
    constraint notifications_body_length check (char_length(body) <= 2000),
  entity_type text null
    constraint notifications_entity_type_valid
      check (entity_type is null or entity_type ~ '^[a-z_]{1,60}$'),
  entity_id uuid null,
  entity_ref text null
    constraint notifications_entity_ref_length check (char_length(entity_ref) <= 60),
  link_path text null,
  status_label text null
    constraint notifications_status_label_length check (char_length(status_label) <= 60),
  created_at timestamptz not null default now(),
  read_at timestamptz null,
  is_unread boolean generated always as (read_at is null) stored,

  constraint notifications_recipient_event_key unique (recipient_profile_id, event_key),
  -- Links stay inside the recipient's own area of the app.
  constraint notifications_link_path_valid check (
    link_path is null
    or (char_length(link_path) <= 200
        and link_path ~ '^/(admin|portal)(/[A-Za-z0-9_-]+)*$'
        and ((audience = 'admin' and link_path ~ '^/admin(/|$)')
             or (audience = 'member' and link_path ~ '^/portal(/|$)')))
  ),
  constraint notifications_read_after_created check (read_at is null or read_at >= created_at)
);

create index notifications_inbox_idx
  on public.notifications (recipient_profile_id, is_unread desc, severity, created_at desc);
create index notifications_category_idx
  on public.notifications (recipient_profile_id, category, created_at desc);

comment on table public.notifications is
  'D28/D29 in-app notifications. One row per recipient profile and event (event_key dedupes). '
  'Informational only. Written only by internal notify helpers from database triggers; '
  'recipients read their own rows and may only set read_at via mark_notification_read / '
  'mark_all_notifications_read.';
comment on column public.notifications.event_key is
  'Business event identity, e.g. payment_submitted:<id>. Unique per recipient (no duplicates).';
comment on column public.notifications.entity_ref is
  'Human-readable reference of the affected record (PS-000001, LN-000002, PSC-000003, …).';
comment on column public.notifications.status_label is
  'Status of the affected record when the event happened (pending is never shown as completed).';

-- ---------------------------------------------------------------------------
-- Guards: only read_at null → timestamp; deletes only as a profile cascade; no truncate
-- ---------------------------------------------------------------------------
create function public.notifications_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (to_jsonb(new) - array['read_at', 'is_unread'])
     is distinct from (to_jsonb(old) - array['read_at', 'is_unread']) then
    raise exception 'notifications are immutable: only the read flag can change'
      using errcode = '42501';
  end if;
  if old.read_at is not null and new.read_at is distinct from old.read_at then
    raise exception 'notification is already marked read' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger notifications_before_update
  before update on public.notifications
  for each row execute function public.notifications_before_update();

create function public.notifications_before_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Allowed only as the ON DELETE CASCADE of the recipient's profile (already gone here).
  if exists (select 1 from public.profiles p where p.id = old.recipient_profile_id) then
    raise exception 'notifications cannot be deleted' using errcode = '42501';
  end if;
  return old;
end;
$$;

create trigger notifications_before_delete
  before delete on public.notifications
  for each row execute function public.notifications_before_delete();

create function public.notifications_no_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'notifications cannot be truncated' using errcode = '42501';
end;
$$;

create trigger notifications_no_truncate
  before truncate on public.notifications
  for each statement execute function public.notifications_no_truncate();

-- ---------------------------------------------------------------------------
-- RLS + privileges
-- ---------------------------------------------------------------------------
alter table public.notifications enable row level security;

create policy notifications_select_own on public.notifications
  for select to authenticated
  using (recipient_profile_id = (select auth.uid()));

revoke all on table public.notifications from public, anon, authenticated, service_role;
grant select on table public.notifications to authenticated;

-- Audit: inserts only (see header).
select audit.attach('public.notifications');
drop trigger audit_log_change on public.notifications;
create trigger audit_log_change
  after insert on public.notifications
  for each row execute function audit.log_change('id');

-- ---------------------------------------------------------------------------
-- Text helpers (internal)
-- ---------------------------------------------------------------------------
create function public.notification_peso(p_centavos numeric)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_centavos is null then 'an amount'
              else (case when p_centavos < 0 then '-' else '' end) || '₱'
                   || to_char(abs(p_centavos) / 100.0, 'FM999,999,999,999,990.00') end;
$$;

create function public.notification_date(p_date date)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(to_char(p_date, 'Mon FMDD, YYYY'), 'an unknown date');
$$;

create function public.notification_member_label(p_member_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select m.member_code || ' ' || m.full_name from public.members m where m.id = p_member_id),
    'A member');
$$;

-- ---------------------------------------------------------------------------
-- Writers (internal)
-- ---------------------------------------------------------------------------
create function public.notify(
  p_recipient uuid,
  p_audience public.app_role,
  p_category public.notification_category,
  p_severity public.notification_severity,
  p_event_key text,
  p_title text,
  p_body text,
  p_entity_type text default null,
  p_entity_id uuid default null,
  p_entity_ref text default null,
  p_link_path text default null,
  p_status_label text default null
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link text := p_link_path;
  v_n integer;
begin
  if p_recipient is null or p_audience is null or p_category is null or p_severity is null
     or p_event_key is null or p_event_key !~ '^[a-z_]+:[^[:space:]]+$'
     or char_length(p_event_key) > 200 then
    return 0;
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_recipient) then
    return 0;
  end if;
  -- A link outside the recipient's own area (or malformed) is dropped, never an error.
  if v_link is not null and not (
       char_length(v_link) <= 200
       and v_link ~ '^/(admin|portal)(/[A-Za-z0-9_-]+)*$'
       and ((p_audience = 'admin' and v_link ~ '^/admin(/|$)')
            or (p_audience = 'member' and v_link ~ '^/portal(/|$)'))) then
    v_link := null;
  end if;

  insert into public.notifications (
    recipient_profile_id, audience, category, severity, event_key, title, body,
    entity_type, entity_id, entity_ref, link_path, status_label
  ) values (
    p_recipient, p_audience, p_category, p_severity, p_event_key,
    left(coalesce(nullif(btrim(p_title), ''), 'Notification'), 200),
    left(coalesce(p_body, ''), 2000),
    case when p_entity_type ~ '^[a-z_]{1,60}$' then p_entity_type end,
    p_entity_id,
    left(nullif(btrim(p_entity_ref), ''), 60),
    v_link,
    left(nullif(btrim(p_status_label), ''), 60)
  )
  on conflict (recipient_profile_id, event_key) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

comment on function public.notify(uuid, public.app_role, public.notification_category,
  public.notification_severity, text, text, text, text, uuid, text, text, text) is
  'INTERNAL. Inserts one notification (deduplicated by recipient + event_key). Never raises on '
  'missing optional data; returns 1 if inserted, 0 if skipped or already present.';

-- Every active admin profile (role admin; auth user present, not deleted, not banned).
create function public.notify_admins(
  p_category public.notification_category,
  p_severity public.notification_severity,
  p_event_key text,
  p_title text,
  p_body text,
  p_entity_type text default null,
  p_entity_id uuid default null,
  p_entity_ref text default null,
  p_link_path text default null,
  p_status_label text default null
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin uuid;
  v_total integer := 0;
begin
  for v_admin in
    select p.id
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.role = 'admin'
       and u.deleted_at is null
       and (u.banned_until is null or u.banned_until <= now())
     order by p.id
  loop
    v_total := v_total + public.notify(v_admin, 'admin', p_category, p_severity, p_event_key,
      p_title, p_body, p_entity_type, p_entity_id, p_entity_ref, p_link_path, p_status_label);
  end loop;
  return v_total;
end;
$$;

-- The member account (member-role profile) linked to the member; none → skipped.
create function public.notify_member(
  p_member_id uuid,
  p_category public.notification_category,
  p_severity public.notification_severity,
  p_event_key text,
  p_title text,
  p_body text,
  p_entity_type text default null,
  p_entity_id uuid default null,
  p_entity_ref text default null,
  p_link_path text default null,
  p_status_label text default null
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_profile uuid;
  v_total integer := 0;
begin
  if p_member_id is null then
    return 0;
  end if;
  for v_profile in
    select p.id from public.profiles p
     where p.member_id = p_member_id and p.role = 'member'
  loop
    v_total := v_total + public.notify(v_profile, 'member', p_category, p_severity, p_event_key,
      p_title, p_body, p_entity_type, p_entity_id, p_entity_ref, p_link_path, p_status_label);
  end loop;
  return v_total;
end;
$$;

-- ---------------------------------------------------------------------------
-- Event triggers
-- ---------------------------------------------------------------------------

-- Membership applications: new (admins) / approved (the new member account).
create function public.membership_applications_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
begin
  if tg_op = 'INSERT' then
    if new.status = 'pending' then
      perform public.notify_admins('membership', 'action', 'application_submitted:' || new.id,
        'New membership application',
        format('%s applied for membership on %s and is awaiting your decision.',
               coalesce(new.full_name, 'An applicant'),
               public.notification_date((new.submitted_at at time zone 'Asia/Manila')::date)),
        'membership_application', new.id, null, '/admin/applications', 'Pending decision');
    end if;
  elsif old.status = 'pending' and new.status = 'approved' and new.member_id is not null then
    select m.member_code into v_code from public.members m where m.id = new.member_id;
    perform public.notify_member(new.member_id, 'membership', 'info',
      'application_approved:' || new.id,
      'Membership approved',
      format('Welcome! Your membership application was approved. Your Member ID is %s.',
             coalesce(v_code, 'shown on your profile')),
      'membership_application', new.id, v_code, '/portal/profile', 'Approved');
  end if;
  -- Rejected applications: the applicant has no account to notify (documented).
  return null;
end;
$$;

create trigger membership_applications_notify
  after insert or update of status on public.membership_applications
  for each row execute function public.membership_applications_notify();

-- Contribution payment confirmations.
create function public.contribution_payment_submissions_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member text := public.notification_member_label(new.member_id);
  v_amount text := public.notification_peso(new.amount_centavos);
  v_paid text := public.notification_date(new.paid_on);
  v_posted text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' then
      return null;
    end if;
    perform public.notify_admins('contributions', 'action', 'payment_submitted:' || new.id,
      format('Payment %s awaiting verification', new.submission_code),
      format('%s reported a contribution payment of %s paid on %s. Pending — not yet counted '
             'in any balance until you verify it.', v_member, v_amount, v_paid),
      'payment_submission', new.id, new.submission_code, '/admin/payments',
      'Pending verification');
    perform public.notify_member(new.member_id, 'contributions', 'info',
      'payment_received:' || new.id,
      'Payment confirmation received',
      format('We received your payment confirmation %s for %s (paid on %s). It is pending '
             'verification and is not yet counted in your savings.',
             new.submission_code, v_amount, v_paid),
      'payment_submission', new.id, new.submission_code, '/portal/payments',
      'Pending verification');
  elsif old.status = 'pending' and new.status = 'verified' then
    -- The posted date is the contribution's actual receipt date chosen by the admin (D26),
    -- which may differ from the date the member reported.
    select public.notification_date(c.txn_date) into v_posted
      from public.contributions c where c.id = new.contribution_id;
    v_posted := coalesce(v_posted, v_paid);
    perform public.notify_admins('contributions', 'info', 'payment_verified:' || new.id,
      format('Payment %s verified', new.submission_code),
      format('%s: contribution payment of %s was verified and posted with receipt date %s '
             '(reported paid on %s).', v_member, v_amount, v_posted, v_paid),
      'payment_submission', new.id, new.submission_code, '/admin/payments', 'Verified');
    perform public.notify_member(new.member_id, 'contributions', 'info',
      'payment_verified:' || new.id,
      'Payment verified & posted',
      format('Your payment %s of %s was verified and posted to your savings with receipt date '
             '%s (you reported paying on %s).', new.submission_code, v_amount, v_posted, v_paid),
      'payment_submission', new.id, new.submission_code, '/portal/contributions',
      'Verified & posted');
  elsif old.status = 'pending' and new.status = 'rejected' then
    perform public.notify_admins('contributions', 'info', 'payment_rejected:' || new.id,
      format('Payment %s rejected', new.submission_code),
      format('%s: payment confirmation of %s (paid on %s) was rejected. Reason: %s',
             v_member, v_amount, v_paid, coalesce(new.review_remarks, 'not given')),
      'payment_submission', new.id, new.submission_code, '/admin/payments', 'Rejected');
    perform public.notify_member(new.member_id, 'contributions', 'action',
      'payment_rejected:' || new.id,
      'Payment confirmation rejected',
      format('Your payment confirmation %s for %s (paid on %s) was rejected and was not added '
             'to your savings. Reason: %s',
             new.submission_code, v_amount, v_paid, coalesce(new.review_remarks, 'not given')),
      'payment_submission', new.id, new.submission_code, '/portal/payments', 'Rejected');
  end if;
  return null;
end;
$$;

create trigger contribution_payment_submissions_notify
  after insert or update of status on public.contribution_payment_submissions
  for each row execute function public.contribution_payment_submissions_notify();

-- D33: the reason of a reversal. reverse_contribution_internal stores the reversal row's remarks
-- as 'Reversal of <original code>: <reason>'; the known prefix is dropped when present, otherwise
-- the whole remarks are shown (never wrong, only less tidy).
create function public.contribution_correction_reason(p_remarks text, p_original_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_remarks is null then null
    when p_original_code is not null
         and left(p_remarks, char_length('Reversal of ' || p_original_code || ': '))
             = 'Reversal of ' || p_original_code || ': '
      then substr(p_remarks, char_length('Reversal of ' || p_original_code || ': ') + 1)
    else p_remarks
  end;
$$;

-- Official D27 item status → notice label (exactly the status, human readable).
create function public.notification_schedule_status_label(p_status text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_status
    when 'paid_in_advance' then 'Paid in advance'
    when 'paid' then 'Paid'
    when 'partially_paid' then 'Partially paid'
    when 'overdue' then 'Overdue'
    when 'unpaid' then 'Unpaid'
    else coalesce(p_status, 'Unknown')
  end;
$$;

-- A run of consecutive fully paid items with the same official status.
create function public.notification_schedule_run(
  p_status text, p_count integer, p_first date, p_last date
)
returns text
language sql
immutable
set search_path = ''
as $$
  select format('%s item(s) due %s: %s.', p_count,
    case when p_first = p_last then public.notification_date(p_first)
         else public.notification_date(p_first) || ' to ' || public.notification_date(p_last) end,
    case p_status when 'paid_in_advance' then 'Paid in Advance' else 'paid' end);
$$;

-- Verified contributions: D33 correction notices, "contribution posted" for direct postings, and
-- D27 allocation outcomes. Fires after contributions_allocate_schedule (same event; triggers on
-- one event fire in name order), so the allocation rows already exist.
--
-- Deterministic signals (transaction-local settings, set only by the RPCs below in this
-- migration — never parsed from text):
--   app.notify_submission = <submission id> while verify_payment_submission posts the
--                           confirmation's contribution → no separate "contribution posted"
--                           (the confirmation's own "verified & posted" notice covers it).
--   app.notify_adjust     = <original contribution id> while adjust_contribution reverses and
--                           replaces a contribution → one combined "Contribution corrected"
--                           notice from the replacement insert; the reversal insert stays silent.
create function public.contributions_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_amount text := public.notification_peso(new.amount_centavos);
  v_received text := public.notification_date(new.txn_date);
  v_adjust text := coalesce(current_setting('app.notify_adjust', true), '');
  v_kind text := case new.kind when 'withdrawal' then 'savings withdrawal' else 'contribution' end;
  v_orig public.contributions%rowtype;
  v_rev public.contributions%rowtype;
  v_reason text;
  v_first record;
  v_prev record;
  v_prev_paid numeric;
  v_it record;
  v_run_status text;
  v_run_count integer := 0;
  v_run_first date;
  v_run_last date;
  v_parts text[] := '{}';
  v_labels text[] := '{}';
  v_has_advance boolean := false;
  v_only_paid boolean := true;
  v_label text;
  v_realloc text := '';
begin
  if new.status <> 'verified' then
    return null;
  end if;

  -- D33 · reversal (reverse_contribution) → "Contribution reversed"; inside adjust_contribution
  -- the replacement insert below sends the combined notice instead.
  if new.reverses_contribution_id is not null then
    if v_adjust = new.reverses_contribution_id::text then
      return null;
    end if;
    select * into v_orig from public.contributions c where c.id = new.reverses_contribution_id;
    v_reason := public.contribution_correction_reason(new.remarks, v_orig.contribution_code);
    perform public.notify_member(new.member_id,
      case new.kind when 'withdrawal' then 'withdrawals' else 'contributions' end
        ::public.notification_category, 'info',
      'contribution_corrected:' || new.reverses_contribution_id,
      'Contribution corrected / reversed',
      case when new.kind = 'withdrawal' then
        format('Your savings withdrawal %s of %s (dated %s) was reversed by %s on %s. Corrected '
               'amount: none — the withdrawal no longer counts, and %s is back in your savings. '
               'Reason: %s',
               coalesce(v_orig.contribution_code, '?'),
               public.notification_peso(v_orig.amount_centavos),
               public.notification_date(v_orig.txn_date), new.contribution_code, v_received,
               public.notification_peso(v_orig.amount_centavos), coalesce(v_reason, 'not given'))
      else
        format('Your contribution %s of %s (dated %s) was reversed by %s on %s. Corrected amount: '
               'none — the original no longer counts in your savings. Its schedule allocations '
               'were reversed and your schedule items re-evaluated, so earlier notices about how '
               'it was applied (e.g. "Advance payment applied") no longer apply. Reason: %s',
               coalesce(v_orig.contribution_code, '?'),
               public.notification_peso(v_orig.amount_centavos),
               public.notification_date(v_orig.txn_date), new.contribution_code, v_received,
               coalesce(v_reason, 'not given'))
      end,
      'contribution', new.reverses_contribution_id, v_orig.contribution_code,
      '/portal/contributions', 'Reversed');
    return null;
  end if;

  -- D33 · replacement posted by adjust_contribution → one "Contribution corrected" notice that
  -- names the original, its reversal and this replacement. No separate "posted" or D27 notice
  -- for the replacement (it must not look like a fresh, unexplained deposit).
  if v_adjust <> '' then
    select * into v_orig from public.contributions c where c.id::text = v_adjust;
    if v_orig.id is not null and v_orig.member_id = new.member_id then
      select * into v_rev from public.contributions c where c.reverses_contribution_id = v_orig.id;
      v_reason := public.contribution_correction_reason(v_rev.remarks, v_orig.contribution_code);
      perform public.notify_member(new.member_id,
        case new.kind when 'withdrawal' then 'withdrawals' else 'contributions' end
          ::public.notification_category, 'info',
        'contribution_corrected:' || v_orig.id,
        'Contribution corrected / reversed',
        format('Your %s %s of %s (dated %s) was corrected: reversed by %s and replaced by %s of '
               '%s (dated %s). Corrected amount: %s.%s Reason: %s',
               v_kind, v_orig.contribution_code, public.notification_peso(v_orig.amount_centavos),
               public.notification_date(v_orig.txn_date),
               coalesce(v_rev.contribution_code, 'a reversal'), new.contribution_code, v_amount,
               v_received, v_amount,
               case when new.kind = 'contribution'
                    then ' The original''s schedule allocations were reversed and your schedule '
                         'items re-evaluated with the corrected amount, so earlier notices about '
                         'how the original was applied (e.g. "Advance payment applied") no '
                         'longer apply.'
                    else '' end,
               coalesce(v_reason, 'not given')),
        'contribution', v_orig.id, v_orig.contribution_code, '/portal/contributions',
        'Corrected');
      return null;
    end if;
  end if;

  if new.kind <> 'contribution' then
    return null;  -- savings withdrawals: S37c
  end if;

  -- A payment confirmation's member gets "verified & posted" from the confirmation itself.
  if coalesce(current_setting('app.notify_submission', true), '') = '' then
    perform public.notify_member(new.member_id, 'contributions', 'info',
      'contribution_posted:' || new.id,
      'Contribution posted',
      format('A contribution of %s received on %s was verified and posted to your savings '
             '(reference %s).', v_amount, v_received, new.contribution_code),
      'contribution', new.id, new.contribution_code, '/portal/contributions',
      'Verified & posted');
  end if;

  -- D27 allocation outcome (by the actual receipt date, D26).
  select i.id, i.due_date into v_first
    from public.contribution_schedule_allocations a
    join public.contribution_schedule_items i on i.id = a.schedule_item_id
   where a.contribution_id = new.id and a.reverses_allocation_id is null
   order by i.due_date
   limit 1;
  if not found then
    return null;  -- no schedule items touched
  end if;

  -- Late: the item just before the first item paid expired unpaid before the receipt date.
  -- At most ONE notice per missed item (event key = the missed item), so later payments never
  -- repeat it.
  select i.id, i.due_date, i.grace_until, i.amount_due_centavos into v_prev
    from public.contribution_schedule_items i
   where i.member_id = new.member_id and i.due_date < v_first.due_date
   order by i.due_date desc
   limit 1;
  if found and v_prev.grace_until < new.txn_date then
    select coalesce(sum(a.amount_centavos), 0) into v_prev_paid
      from public.contribution_schedule_allocations a where a.schedule_item_id = v_prev.id;
    if v_prev_paid < v_prev.amount_due_centavos then
      perform public.notify_member(new.member_id, 'schedules', 'info',
        'contribution_late_allocated:' || v_prev.id,
        'Payment applied to the next eligible schedule',
        format('Your contribution of %s was received on %s, after the grace period of the item '
               'due %s ended (%s). That item stays Unpaid/Overdue and can no longer be paid. '
               'This payment was applied to the next eligible schedule item(s), starting with '
               'the item due %s.',
               v_amount, v_received, public.notification_date(v_prev.due_date),
               public.notification_date(v_prev.grace_until),
               public.notification_date(v_first.due_date)),
        'contribution', new.id, new.contribution_code, '/portal/contributions',
        'Applied to next schedule');
    end if;
  end if;

  -- Schedule outcome, worded strictly from the OFFICIAL item status
  -- (contribution_schedule_item_details.status = contribution_schedule_status(…, manila_today())),
  -- evaluated after allocation. Statuses are "as of" today and stated as such:
  --   paid_in_advance → "Paid in Advance"; paid → "paid";
  --   partially_paid  → amount applied + amount still due + grace end;
  --   overdue         → amount applied + "Overdue — grace period has ended; it can no longer be
  --                     paid" (never "still due", D27/D29);
  --   unpaid          → amount applied + still due before its grace ends.
  -- Sent only when at least one touched item is not plainly "paid" (a fully paid, past item is
  -- already covered by the posted / verified notice). Status label = the official status(es) of
  -- the items described, in due-date order.
  for v_it in
    select d.id, d.due_date, d.grace_until, d.amount_due_centavos,
           d.amount_allocated_centavos as allocated, d.status,
           sum(a.amount_centavos) as applied
      from public.contribution_schedule_allocations a
      join public.contribution_schedule_item_details d on d.id = a.schedule_item_id
     where a.contribution_id = new.id and a.reverses_allocation_id is null
     group by d.id, d.due_date, d.grace_until, d.amount_due_centavos,
              d.amount_allocated_centavos, d.status
     order by d.due_date
  loop
    v_label := public.notification_schedule_status_label(v_it.status);
    if not (v_label = any (v_labels)) then
      v_labels := v_labels || v_label;
    end if;
    if v_it.status <> 'paid' then
      v_only_paid := false;
    end if;
    if v_it.status = 'paid_in_advance' then
      v_has_advance := true;
    end if;

    -- Close a run of fully paid items when the status changes.
    if v_run_count > 0 and v_run_status is distinct from v_it.status then
      v_parts := v_parts || public.notification_schedule_run(v_run_status, v_run_count,
                                                             v_run_first, v_run_last);
      v_run_count := 0;
    end if;

    if v_it.status in ('paid', 'paid_in_advance') then
      if v_run_count = 0 then
        v_run_status := v_it.status;
        v_run_first := v_it.due_date;
      end if;
      v_run_count := v_run_count + 1;
      v_run_last := v_it.due_date;
    elsif v_it.status = 'overdue' then
      v_parts := v_parts || format('Item due %s: %s applied; Overdue — this item''s grace period '
        'has ended; it can no longer be paid.', public.notification_date(v_it.due_date),
        public.notification_peso(v_it.applied));
    elsif v_it.status = 'partially_paid' then
      v_parts := v_parts || format('Item due %s: %s applied; partially paid, %s still due '
        '(grace period ends %s).', public.notification_date(v_it.due_date),
        public.notification_peso(v_it.applied),
        public.notification_peso(v_it.amount_due_centavos - v_it.allocated),
        public.notification_date(v_it.grace_until));
    else
      v_parts := v_parts || format('Item due %s: %s applied; unpaid, %s still due before its '
        'grace period ends on %s.', public.notification_date(v_it.due_date),
        public.notification_peso(v_it.applied),
        public.notification_peso(v_it.amount_due_centavos - greatest(v_it.allocated, 0)),
        public.notification_date(v_it.grace_until));
    end if;
  end loop;
  if v_run_count > 0 then
    v_parts := v_parts || public.notification_schedule_run(v_run_status, v_run_count,
                                                           v_run_first, v_run_last);
  end if;

  if cardinality(v_parts) > 0 and not v_only_paid then
    perform public.notify_member(new.member_id, 'schedules', 'info',
      'contribution_schedule:' || new.id,
      case when v_has_advance then 'Advance payment applied'
           else 'Payment applied to your schedule' end,
      format('Your contribution of %s received on %s was applied to your contribution schedule '
             '(status as of %s): %s Schedule due dates do not change.',
             v_amount, v_received, public.notification_date(public.manila_today()),
             array_to_string(v_parts, ' ')),
      'contribution', new.id, new.contribution_code, '/portal/contributions',
      left(array_to_string(v_labels, ' / '), 60));
  end if;
  return null;
end;
$$;

create trigger contributions_notify
  after insert on public.contributions
  for each row execute function public.contributions_notify();

-- ---------------------------------------------------------------------------
-- Notification markers in two existing RPCs (create or replace; bodies copied verbatim from
-- 20261129104738_transaction_date_policy.sql — the ONLY change is the set_config lines marked
-- S37a, which set / clear a transaction-local setting read by contributions_notify; grants,
-- comments, checks, locks and results are unchanged).
-- ---------------------------------------------------------------------------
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

create or replace function public.verify_payment_submission(
  p_submission_id uuid,
  p_account_id uuid,
  p_txn_date date default null,
  p_remarks text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_sub public.contribution_payment_submissions%rowtype;
  v_member public.members%rowtype;
  v_account uuid;
  v_remarks text := public.payment_review_remarks(p_remarks);
  v_contribution_id uuid;
  v_date date;
begin
  if not public.is_admin() then
    raise exception 'only administrators can verify payment confirmations' using errcode = '42501';
  end if;
  if p_submission_id is null then
    raise exception 'payment confirmation is required' using errcode = '22004';
  end if;
  if v_remarks is not null and char_length(v_remarks) > 500 then
    raise exception 'remarks must be at most 500 characters' using errcode = '22023';
  end if;

  -- The row lock serialises concurrent reviews of the same submission (see S16 header).
  select * into v_sub
    from public.contribution_payment_submissions s
   where s.id = p_submission_id
     for update;
  if not found then
    raise exception 'payment confirmation not found' using errcode = '22023';
  end if;
  if v_sub.status <> 'pending' then
    raise exception 'payment confirmation % is already %', v_sub.submission_code, v_sub.status
      using errcode = '55000';
  end if;

  -- D26: the posted date is the actual receipt date and can never be in the future. A member
  -- may submit with tomorrow's date (S15 allowance); it stays pending until that date arrives.
  v_date := coalesce(p_txn_date, v_sub.paid_on);
  if public.is_future_manila(v_date) then
    raise exception 'future-dated actual transactions are not allowed: the payment date % is '
      'after today (%, Asia/Manila); verify it on or after the date the money was received, or '
      'enter the actual receipt date', v_date, public.manila_today()
      using errcode = '22023';
  end if;

  -- D13: contributions need an active member. Lock the member row (the shared path re-checks
  -- under the same lock) so the status cannot change underneath us.
  select * into v_member
    from public.members m
   where m.id = v_sub.member_id
     for no key update;
  if v_member.status <> 'active' then
    raise exception 'member % is % and cannot receive contributions; reject this payment confirmation instead',
      v_member.member_code, v_member.status using errcode = '22023';
  end if;

  v_account := coalesce(p_account_id, v_sub.account_hint);
  if v_account is null then
    raise exception 'choose the fund location that received the payment' using errcode = '22004';
  end if;

  -- S37a: notification marker (transaction-local; read only by contributions_notify).
  perform set_config('app.notify_submission', v_sub.id::text, true);

  -- Amount, member, method and reference come from the submission, never from parameters.
  v_contribution_id := public.post_verified_contribution(
    v_uid,
    v_sub.member_id,
    v_date,
    v_sub.amount_centavos,
    v_sub.payment_method,
    v_account,
    v_sub.reference_no,
    v_remarks,
    'contribution',
    'payment confirmation ' || v_sub.submission_code
  );
  perform set_config('app.notify_submission', '', true);

  update public.contribution_payment_submissions
     set status = 'verified',
         reviewed_by = v_uid,
         reviewed_at = now(),
         review_remarks = v_remarks,
         contribution_id = v_contribution_id
   where id = v_sub.id;

  return v_contribution_id;
end;
$$;

-- Loans: application (INSERT pending) and status changes.
create function public.loans_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member text := public.notification_member_label(new.member_id);
  v_app public.loan_applications%rowtype;
  v_principal text := public.notification_peso(new.principal_centavos);
  v_rate text := coalesce(trim_scale(new.monthly_rate_percent)::text, '?');
begin
  select * into v_app from public.loan_applications a where a.id = new.application_id;

  if tg_op = 'INSERT' then
    if new.status <> 'pending' then
      return null;
    end if;
    perform public.notify_admins('loans', 'action', 'loan_application_submitted:' || new.id,
      format('New loan application %s', coalesce(v_app.application_code, new.loan_code)),
      format('%s applied for a loan of %s over %s month(s). Awaiting your approval.',
             v_member, public.notification_peso(v_app.requested_amount_centavos),
             coalesce(v_app.requested_term_months::text, '?')),
      'loan', new.id, coalesce(v_app.application_code, new.loan_code),
      '/admin/loans/' || new.id || '/review', 'Pending approval');
    perform public.notify_member(new.member_id, 'loans', 'info',
      'loan_application_submitted:' || new.id,
      'Loan application submitted',
      format('Your loan application %s for %s (%s month(s)) was submitted and is pending '
             'review. No money has been released.',
             coalesce(v_app.application_code, new.loan_code),
             public.notification_peso(v_app.requested_amount_centavos),
             coalesce(v_app.requested_term_months::text, '?')),
      'loan', new.id, coalesce(v_app.application_code, new.loan_code),
      '/portal/loans/' || new.id, 'Pending review');
    return null;
  end if;

  if old.status = 'pending' and new.status = 'approved' then
    perform public.notify_admins('loans', 'action', 'loan_approved:' || new.id,
      format('Loan %s approved — awaiting disbursement', new.loan_code),
      format('%s: %s approved at %s%% per month. Not released yet — release the money to '
             'start the loan.', v_member, v_principal, v_rate),
      'loan', new.id, new.loan_code, '/admin/loans/' || new.id, 'Approved – awaiting release');
    perform public.notify_member(new.member_id, 'loans', 'info', 'loan_approved:' || new.id,
      'Loan approved',
      format('Your loan %s was approved for %s at %s%% per month. It has not been released '
             'yet; you will be notified when the money is disbursed.',
             new.loan_code, v_principal, v_rate),
      'loan', new.id, new.loan_code, '/portal/loans/' || new.id, 'Approved – awaiting release');
  elsif old.status = 'pending' and new.status = 'rejected' then
    perform public.notify_member(new.member_id, 'loans', 'info', 'loan_rejected:' || new.id,
      'Loan application not approved',
      format('Your loan application %s was not approved. Reason: %s',
             coalesce(v_app.application_code, new.loan_code),
             coalesce(new.review_remarks, 'not given')),
      'loan', new.id, coalesce(v_app.application_code, new.loan_code),
      '/portal/loans/' || new.id, 'Rejected');
  elsif old.status = 'approved' and new.status = 'released' then
    perform public.notify_member(new.member_id, 'loans', 'info', 'loan_released:' || new.id,
      'Loan released',
      format('Your loan %s of %s was released to you on %s. Interest accrues daily on the '
             'outstanding principal at %s%% per month; due date %s.',
             new.loan_code, v_principal, public.notification_date(new.loan_date), v_rate,
             public.notification_date(new.due_date)),
      'loan', new.id, new.loan_code, '/portal/loans/' || new.id, 'Released');
  end if;
  return null;
end;
$$;

create trigger loans_notify
  after insert or update of status on public.loans
  for each row execute function public.loans_notify();

-- Loan repayment confirmations (pending notices; verification is announced on allocation).
create function public.loan_repayment_submissions_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member text := public.notification_member_label(new.member_id);
  v_loan text;
  v_amount text := public.notification_peso(new.amount_centavos);
  v_paid text := public.notification_date(new.paid_on);
begin
  select l.loan_code into v_loan from public.loans l where l.id = new.loan_id;
  v_loan := coalesce(v_loan, 'your loan');

  if tg_op = 'INSERT' then
    if new.status <> 'pending' then
      return null;
    end if;
    perform public.notify_admins('loans', 'action', 'repayment_submitted:' || new.id,
      format('Loan repayment %s awaiting verification', new.submission_code),
      format('%s reported a repayment of %s on %s for loan %s. Pending — the loan balance is '
             'unchanged until you verify it.', v_member, v_amount, v_paid, v_loan),
      'loan_repayment_submission', new.id, new.submission_code, '/admin/loan-payments',
      'Pending verification');
    perform public.notify_member(new.member_id, 'loans', 'info',
      'repayment_received:' || new.id,
      'Repayment confirmation received',
      format('We received your repayment confirmation %s of %s (paid on %s) for loan %s. It is '
             'pending verification; your loan balance does not change until it is verified.',
             new.submission_code, v_amount, v_paid, v_loan),
      'loan_repayment_submission', new.id, new.submission_code,
      '/portal/loans/' || new.loan_id, 'Pending verification');
  elsif old.status = 'pending' and new.status = 'rejected' then
    perform public.notify_member(new.member_id, 'loans', 'action',
      'repayment_rejected:' || new.id,
      'Repayment confirmation rejected',
      format('Your repayment confirmation %s of %s (paid on %s) for loan %s was rejected and '
             'was not applied to your loan. Reason: %s',
             new.submission_code, v_amount, v_paid, v_loan,
             coalesce(new.review_remarks, 'not given')),
      'loan_repayment_submission', new.id, new.submission_code,
      '/portal/loans/' || new.loan_id, 'Rejected');
  end if;
  return null;
end;
$$;

create trigger loan_repayment_submissions_notify
  after insert or update of status on public.loan_repayment_submissions
  for each row execute function public.loan_repayment_submissions_notify();

-- Verified & posted repayment with the updated balance (both posting paths allocate here).
create function public.repayment_allocations_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rp public.loan_repayments%rowtype;
  v_loan text;
begin
  select * into v_rp from public.loan_repayments r where r.id = new.repayment_id;
  if v_rp.id is null then
    return null;
  end if;
  select l.loan_code into v_loan from public.loans l where l.id = new.loan_id;
  v_loan := coalesce(v_loan, 'your loan');

  perform public.notify_member(v_rp.member_id, 'loans', 'info',
    'repayment_posted:' || v_rp.id,
    case when new.principal_after = 0 and new.unpaid_interest_after = 0
         then 'Repayment posted — loan fully paid'
         else 'Repayment verified & posted' end,
    format('Your repayment %s of %s (paid on %s) for loan %s was verified and posted: %s '
           'interest and %s principal. Outstanding principal is now %s; unpaid interest as of '
           '%s is %s.',
           v_rp.repayment_code, public.notification_peso(v_rp.amount_centavos),
           public.notification_date(v_rp.paid_on), v_loan,
           public.notification_peso(new.interest_paid_centavos),
           public.notification_peso(new.principal_paid_centavos),
           public.notification_peso(new.principal_after),
           public.notification_date(new.accrued_to),
           public.notification_peso(new.unpaid_interest_after)),
    'loan_repayment', v_rp.id, v_rp.repayment_code, '/portal/loans/' || new.loan_id,
    'Verified & posted');
  return null;
end;
$$;

create trigger repayment_allocations_notify
  after insert on public.repayment_allocations
  for each row execute function public.repayment_allocations_notify();

-- Profit-share runs (D24: calculate → review → approve → "Approved – Ready to Post" → post).
create function public.profit_share_runs_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_name text;
  v_ref text;
begin
  select p.period_code, p.name into v_code, v_name
    from public.profit_sharing_periods p where p.id = new.period_id;
  v_ref := coalesce(v_code, 'profit period');

  if tg_op = 'INSERT' then
    if new.status = 'preliminary' then
      perform public.notify_admins('profit_sharing', 'action',
        'profit_run_calculated:' || new.id,
        format('Profit-share calculation %s awaiting review', v_ref),
        format('Run %s for %s: distributable profit %s across %s eligible member(s). Review the '
               'calculation and member allocations, then approve.',
               new.run_no, coalesce(v_name, v_ref),
               public.notification_peso(new.distributable_centavos), new.eligible_count),
        'profit_share_run', new.id, v_code, '/admin/profit-sharing/' || new.period_id,
        'Awaiting review');
    end if;
  elsif old.status = 'preliminary' and new.status = 'approved' then
    perform public.notify_admins('profit_sharing', 'action', 'profit_run_approved:' || new.id,
      format('Profit share %s: Approved – Ready to Post', v_ref),
      format('The distribution for %s (%s to %s eligible member(s)) is approved but NOT posted: '
             'no member has been credited yet. Review the confirmation summary and use '
             '"Post Distribution" to credit members.',
             coalesce(v_name, v_ref), public.notification_peso(new.distributable_centavos),
             new.eligible_count),
      'profit_share_run', new.id, v_code,
      '/admin/profit-sharing/' || new.period_id || '/distribution', 'Approved – Ready to Post');
  elsif old.status = 'approved' and new.status = 'posted' then
    perform public.notify_admins('profit_sharing', 'info', 'profit_run_posted:' || new.id,
      format('Profit share %s posted', v_ref),
      format('Profit-sharing credits totalling %s for %s were posted to members'' savings.',
             public.notification_peso(new.distributable_centavos), coalesce(v_name, v_ref)),
      'profit_share_run', new.id, v_code,
      '/admin/profit-sharing/' || new.period_id || '/distribution', 'Posted');
  end if;
  return null;
end;
$$;

create trigger profit_share_runs_notify
  after insert or update of status on public.profit_share_runs
  for each row execute function public.profit_share_runs_notify();

-- Profit-share credit posted to a member (originals only; reversals are not announced here).
create function public.profit_share_credits_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_name text;
  v_year text;
begin
  if new.reverses_credit_id is not null then
    return null;
  end if;
  select p.period_code, p.name, extract(year from p.period_end)::integer::text
    into v_code, v_name, v_year
    from public.profit_sharing_periods p where p.id = new.period_id;

  perform public.notify_member(new.member_id, 'profit_sharing', 'info',
    'profit_credit_posted:' || new.id,
    'Profit share credited',
    format('A profit-sharing credit of %s for %s (financial year %s) was posted to your savings '
           'on %s. Credit reference %s.',
           public.notification_peso(new.amount_centavos),
           coalesce(v_name, v_code, 'the profit period'), coalesce(v_year, '?'),
           public.notification_date(new.posted_on), new.credit_code),
    'profit_share_credit', new.id, new.credit_code, '/portal/profit-share', 'Posted');
  return null;
end;
$$;

create trigger profit_share_credits_notify
  after insert on public.profit_share_credits
  for each row execute function public.profit_share_credits_notify();

-- Password changed (auth.users is updated by GoTrue as supabase_auth_admin).
create function public.auth_users_notify_password_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.app_role;
begin
  if new.encrypted_password is not distinct from old.encrypted_password
     or coalesce(new.encrypted_password, '') = '' then
    return null;
  end if;
  select p.role into v_role from public.profiles p where p.id = new.id;
  if v_role is null then
    return null;
  end if;
  -- One event per new password hash (idempotent; a later change is a new event).
  perform public.notify(new.id, v_role, 'account', 'info',
    'password_changed:' || new.id || ':' || md5(new.encrypted_password),
    'Password changed',
    format('Your password was changed on %s (Asia/Manila). If you did not do this, contact '
           'the administrator immediately.',
           to_char(now() at time zone 'Asia/Manila', 'Mon FMDD, YYYY FMHH12:MI AM')),
    'account', new.id, null,
    case when v_role = 'admin' then '/admin' else '/portal/profile' end, 'Changed');
  return null;
end;
$$;

create trigger on_auth_user_password_changed
  after update of encrypted_password on auth.users
  for each row execute function public.auth_users_notify_password_changed();

-- Account (member) status changed.
create function public.members_notify_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is not distinct from old.status then
    return null;
  end if;
  perform public.notify_member(new.id, 'account',
    case when new.status = 'active' then 'info' else 'action' end::public.notification_severity,
    'account_status:' || new.id || ':' || new.status || ':'
      || floor(extract(epoch from new.updated_at) * 1000000)::bigint,
    format('Account status: %s', initcap(new.status::text)),
    format('Your membership account %s changed from %s to %s.%s',
           new.member_code, old.status, new.status,
           case when new.status = 'active' then ''
                else ' Contact the administrator if you have questions.' end),
    'member', new.id, new.member_code, '/portal/profile', initcap(new.status::text));
  return null;
end;
$$;

create trigger members_notify_status
  after update of status on public.members
  for each row execute function public.members_notify_status();

-- ---------------------------------------------------------------------------
-- Read-flag RPCs (the only API writes)
-- ---------------------------------------------------------------------------
create function public.mark_notification_read(p_notification_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'mark_notification_read: not authenticated' using errcode = '42501';
  end if;
  update public.notifications n
     set read_at = now()
   where n.id = p_notification_id and n.recipient_profile_id = v_uid and n.read_at is null;
  if found then
    return true;
  end if;
  if exists (select 1 from public.notifications n
              where n.id = p_notification_id and n.recipient_profile_id = v_uid) then
    return false;  -- already read
  end if;
  raise exception 'notification not found' using errcode = 'P0002';
end;
$$;

comment on function public.mark_notification_read(uuid) is
  'Marks one of the caller''s own notifications read. true = marked, false = already read; '
  'another user''s (or unknown) notification → P0002.';

create function public.mark_all_notifications_read(
  p_category public.notification_category default null
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer;
begin
  if v_uid is null then
    raise exception 'mark_all_notifications_read: not authenticated' using errcode = '42501';
  end if;
  update public.notifications n
     set read_at = now()
   where n.recipient_profile_id = v_uid and n.read_at is null
     and (p_category is null or n.category = p_category);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

comment on function public.mark_all_notifications_read(public.notification_category) is
  'Marks all of the caller''s unread notifications read (optionally one category). Returns the '
  'number marked.';

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------
revoke execute on function
  public.notifications_before_update(),
  public.notifications_before_delete(),
  public.notifications_no_truncate(),
  public.notification_peso(numeric),
  public.notification_date(date),
  public.notification_member_label(uuid),
  public.notify(uuid, public.app_role, public.notification_category,
    public.notification_severity, text, text, text, text, uuid, text, text, text),
  public.notify_admins(public.notification_category, public.notification_severity, text, text,
    text, text, uuid, text, text, text),
  public.notify_member(uuid, public.notification_category, public.notification_severity, text,
    text, text, text, uuid, text, text, text),
  public.membership_applications_notify(),
  public.contribution_payment_submissions_notify(),
  public.contributions_notify(),
  public.contribution_correction_reason(text, text),
  public.notification_schedule_status_label(text),
  public.notification_schedule_run(text, integer, date, date),
  public.loans_notify(),
  public.loan_repayment_submissions_notify(),
  public.repayment_allocations_notify(),
  public.profit_share_runs_notify(),
  public.profit_share_credits_notify(),
  public.auth_users_notify_password_changed(),
  public.members_notify_status()
  from public, anon, authenticated, service_role;

revoke execute on function public.mark_notification_read(uuid),
  public.mark_all_notifications_read(public.notification_category)
  from public, anon, service_role;
grant execute on function public.mark_notification_read(uuid),
  public.mark_all_notifications_read(public.notification_category)
  to authenticated;
