-- S37b · Automatic reminders & member "Reminders / Upcoming Payments" (owner decisions D29
-- "Reminders", D30, D35; D19, D26, D27, D28).
--
-- Reminders are INFORMATIONAL ONLY. Nothing here posts, approves, allocates, releases or changes
-- any balance, ledger row, contribution, schedule allocation, loan or loan_state. The only rows
-- written are notifications (through the S37a helpers notify_member / notify_admins) and — via the
-- existing S33b ensure_contribution_schedule_internal(), exactly like every schedule read RPC —
-- missing contribution schedule TRACKING items (see "Schedule generation" below) — plus one
-- append-only row in public.member_reactivations each time a member becomes active again (the
-- D35 reactivation rule below; status history only, no money).
--
--   * Settings (columns on the single system_settings row; admins edit them through the existing
--     column grants + RLS, like every other setting; audited by the S08 system_settings trigger):
--       reminders_enabled              default true  — master switch for the daily job
--       contribution_reminders_enabled default true  — member contribution-schedule reminders
--       loan_reminders_enabled         default true  — member loan reminders
--       admin_schedule_digest_enabled  default true  — the admin daily digest
--       contribution_lead_days         default 3 (0–14) — "upcoming" notice N days before due
--       loan_lead_days                 default 3 (0–14) — "upcoming" notice N days before a loan
--                                                         reminder date
--       reminder_timezone              'Asia/Manila' (the only allowed value). Per-member time
--                                      zones are NOT stored: every member is in Asia/Manila and
--                                      every reminder date uses manila_today() semantics (D26).
--     The switches govern the daily NOTIFICATIONS only. The dashboard section (my_reminders) is a
--     status view of the member's own obligations and is always shown.
--
--   * ONE read source: public.reminder_items(p_today, p_member_id) (internal).
--     Rows per obligation:
--       contribution — schedule items NOT fully allocated, of ACTIVE members only (D30; the admin
--         digest uses the same rows, D35(2)), that are due within the next 31 days, due today, in
--         grace, or whose grace ended at most 30 days ago (D35(4): fixed windows, not settings —
--         the "expired" notice stays visible for 30 days; older Overdue items remain in the
--         schedule/history pages), EXCLUDING items whose grace ended before the member's most
--         recent reactivation (D35(1), see "Reactivation rule" below). official_status is the
--         OFFICIAL contribution_schedule_item_details.status (never re-derived); amount_due is
--         the unpaid remainder (amount_due − allocated).
--       loan — released loans that are not fully paid (any member status): the latest PASSED
--         reminder date while its D19 obligation is not covered (amount due = obligation(k) −
--         interest paid to date; on the final reminder with overdue_on_maturity_balance on: the
--         whole balance), and the NEXT reminder date (amount due = interest needed to be current
--         on that date = loan_quote(as_of = date).unpaid_interest_total; final reminder with the
--         maturity rule: the payoff). Rows with nothing due are omitted. Loan details: outstanding
--         principal (loan_state), accrued interest to p_today (posted unpaid + accrued since the
--         last posting, exact + carry, rounded half-up once — = loan_quote(p_today)), total
--         outstanding (= loan_quote payoff).
--     reminder_status: upcoming | due_today | grace_period | overdue (contribution overdue ⇔
--     official status 'overdue'); days_to_due; days_left_in_grace (only while in grace; 0 = last
--     day); stage due on p_today: lead | due_today | grace (first grace day) | grace_last_day |
--     overdue | null.
--     p_today must be Manila today: the official D27 status is evaluated as of Manila today, so a
--     different date would mix two "todays". Tests move today with app.manila_today_override.
--
--   * run_daily_reminders(p_today default manila_today()) — SECURITY DEFINER, search_path '',
--     EXECUTE revoked from every API role (pg_cron / postgres only). Turns the stage of every row
--     into one in-app notification with event keys
--       contrib_reminder:<schedule item id>:<stage>
--       loan_reminder:<loan id>:<reminder date>:<stage>
--       admin_schedule_digest:<date>
--     notify() inserts with ON CONFLICT DO NOTHING on (recipient, event_key), so re-running the
--     same day or a later day never duplicates.
--     Contribution wording is taken from the OFFICIAL item status: lead / due_today / grace /
--     grace_last_day are sent only while the official status is unpaid or partially_paid
--     (wording "Unpaid" / "Partially Paid" + remaining amount); overdue only when the official
--     status is overdue, and it states that the item can no longer be paid and that the next
--     payment goes to the next eligible schedule item (it never asks the member to pay it).
--     Loan stages: lead (loan_lead_days before the reminder date), due_today, and — D35(3) —
--     exactly three follow-up notices while the D19 obligation is not covered: grace (the day
--     after the reminder date), grace_last_day (date + grace days = grace day 5) and overdue (on
--     becoming overdue, the day after the grace); the dashboard keeps showing the row until the
--     obligation is covered. Each states loan ref, reminder date, outstanding principal, accrued
--     interest, total outstanding and amount due.
--     Admin digest (one per day, only when some count is non-zero): contribution items due within
--     contribution_lead_days (incl. today), items in grace, items that became overdue today
--     (grace ended yesterday) — counted over ACTIVE members' items only (D35(2); inactive and
--     suspended members' items stay visible in the admin schedule views and reports, which this
--     slice does not change) — and loans with an uncovered obligation after a reminder date.
--
--   * Rules documented (owner to confirm where marked):
--       - Fully paid items, covered loan obligations and fully paid loans have no row → no
--         further reminders. Paid-in-advance items are fully allocated → no reminders.
--       - Missed days (job did not run): only the stage due on p_today is sent; no back-fill of
--         lead / due_today / grace notices. The overdue notice is the exception: it is sent on
--         the first run within 7 days after the grace ended if it was not sent yet (so a short
--         outage does not lose it, and a long-ago expiry never produces a burst).
--       - Inactive / suspended members get no contribution reminders and their dashboard shows
--         no contribution rows (D30); their records are untouched. After reactivation, reminders
--         resume with the stage due on that day for items still in the source; stages that passed
--         while inactive are not back-filled.
--       - Reactivation rule (D35(1)): a reactivated member gets NO overdue notice — and no
--         dashboard row — for an item that went overdue while they were inactive/suspended;
--         reminders resume only for items still payable. Deterministic rule: a contribution item
--         is excluded from the source when its grace_until < the member's most recent
--         reactivation date (max(member_reactivations.reactivated_on)), i.e. the item was
--         already unpayable on the day the member became active again. An item still in grace on
--         the reactivation day (grace_until >= reactivated_on) stays and gets its remaining
--         stages, including the overdue notice when its grace ends. A member never reactivated
--         (no row) is unaffected, so the 7-day overdue catch-up above still applies to always-
--         active members.
--         public.member_reactivations (append-only, internal: RLS on with no policies, all API
--         privileges revoked, audited) gets one row per transition of members.status from
--         inactive/suspended to active, dated public.manila_today() (D26), written by the
--         SECURITY DEFINER trigger members_record_reactivation (status changes are made by admins
--         through the members column grants). It is back-filled from the S05 audit trail
--         (UPDATEs of public.members whose status went from non-active to active, dated in
--         Asia/Manila), so reactivations before this migration are honoured too.
--       - Loan reminders are sent regardless of member status (only contribution reminders are
--         covered by D30).
--
--   * Schedule generation: before reading, run_daily_reminders / my_reminders / member_reminders
--     call the S33b ensure_contribution_schedule_internal(member, today + 12 months) — the same
--     call (and horizon) every schedule read RPC makes. It creates missing tracking items and
--     refreshes untouched future items; it can only touch allocations through the S33b
--     deterministic remainder catch-up (money beyond the 120-month horizon), never by itself.
--
--   * Read RPCs (no API writes): my_reminders() — the caller's own rows, nearest due date first;
--     member_reminders(p_member_id) — admins only. Both return rows of reminder_items.
--
--   * pg_cron job 'reminders-daily' at 16:15 UTC = 00:15 Asia/Manila (after 'overdue-daily' at
--     00:05), guarded like S25: if pg_cron is unavailable the migration succeeds with a notice.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
alter table public.system_settings
  add column reminders_enabled boolean not null default true,
  add column contribution_reminders_enabled boolean not null default true,
  add column loan_reminders_enabled boolean not null default true,
  add column admin_schedule_digest_enabled boolean not null default true,
  add column contribution_lead_days integer not null default 3
    constraint system_settings_contribution_lead_days_range
      check (contribution_lead_days between 0 and 14),
  add column loan_lead_days integer not null default 3
    constraint system_settings_loan_lead_days_range check (loan_lead_days between 0 and 14),
  add column reminder_timezone text not null default 'Asia/Manila'
    constraint system_settings_reminder_timezone_manila check (reminder_timezone = 'Asia/Manila');

comment on column public.system_settings.reminders_enabled is
  'D29: master switch of the daily reminder job (notifications only; the dashboard section is '
  'always shown).';
comment on column public.system_settings.contribution_reminders_enabled is
  'D29: daily contribution-schedule reminders to members (ACTIVE members only, D30).';
comment on column public.system_settings.loan_reminders_enabled is
  'D29: daily loan reminders to members.';
comment on column public.system_settings.admin_schedule_digest_enabled is
  'D29: one daily admin digest of contribution items due soon / in grace / newly overdue and '
  'loans with an uncovered obligation (only when non-zero).';
comment on column public.system_settings.contribution_lead_days is
  'D29: days before a contribution due date the "upcoming" reminder is sent (0 = none; 0–14).';
comment on column public.system_settings.loan_lead_days is
  'D29: days before a loan reminder date the "upcoming" reminder is sent (0 = none; 0–14).';
comment on column public.system_settings.reminder_timezone is
  'Reminder time zone. Only Asia/Manila: per-member time zones are not stored (manila_today()).';

grant update (
  reminders_enabled, contribution_reminders_enabled, loan_reminders_enabled,
  admin_schedule_digest_enabled, contribution_lead_days, loan_lead_days
) on table public.system_settings to authenticated;

-- ---------------------------------------------------------------------------
-- Member reactivations (D35(1)): status history used by the reactivation rule (internal)
-- ---------------------------------------------------------------------------
create table public.member_reactivations (
  id bigint generated always as identity primary key,
  member_id uuid not null references public.members (id) on delete cascade,
  previous_status public.member_status not null
    constraint member_reactivations_previous_not_active check (previous_status <> 'active'),
  reactivated_on date not null,
  recorded_at timestamptz not null default now()
);

comment on table public.member_reactivations is
  'D35(1): one append-only row per member status change from inactive/suspended to active, '
  'dated Manila today. Internal (reminder reactivation rule); no API access.';

create index member_reactivations_member_idx
  on public.member_reactivations (member_id, reactivated_on);

alter table public.member_reactivations enable row level security;
revoke all on table public.member_reactivations from public, anon, authenticated, service_role;
select audit.attach('public.member_reactivations');

create function public.member_reactivations_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'public.member_reactivations is append-only: % is not allowed', tg_op
    using errcode = '42501';
end;
$$;

create trigger member_reactivations_no_update_delete
  before update or delete on public.member_reactivations
  for each row execute function public.member_reactivations_append_only();

create function public.members_record_reactivation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.member_reactivations (member_id, previous_status, reactivated_on)
  values (new.id, old.status, public.manila_today());
  return null;
end;
$$;

-- Fires inside the admin's UPDATE (column grant on members.status) → SECURITY DEFINER so the
-- caller needs no privilege on member_reactivations.
create trigger members_record_reactivation
  after update of status on public.members
  for each row
  when (old.status is distinct from 'active' and new.status = 'active')
  execute function public.members_record_reactivation();

-- Back-fill earlier reactivations from the S05 audit trail (Asia/Manila dates).
insert into public.member_reactivations (member_id, previous_status, reactivated_on, recorded_at)
select m.id, (a.old_data ->> 'status')::public.member_status,
       (a.occurred_at at time zone 'Asia/Manila')::date, a.occurred_at
  from public.audit_logs a
  join public.members m on m.id::text = a.record_id
 where a.table_name = 'public.members'
   and a.action = 'UPDATE'
   and a.old_data ->> 'status' in ('inactive', 'suspended')
   and a.new_data ->> 'status' = 'active'
 order by a.id;

revoke execute on function public.member_reactivations_append_only()
  from public, anon, authenticated, service_role;
revoke execute on function public.members_record_reactivation()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The one read source (internal)
-- ---------------------------------------------------------------------------
create function public.reminder_items(
  p_today date,
  p_member_id uuid default null
)
returns table (
  member_id uuid,
  kind text,
  entity_id uuid,
  entity_ref text,
  installment_no integer,
  due_date date,
  grace_until date,
  scheduled_amount_centavos bigint,
  amount_paid_centavos bigint,
  amount_due_centavos bigint,
  principal_outstanding_centavos bigint,
  accrued_interest_centavos bigint,
  total_outstanding_centavos bigint,
  official_status text,
  reminder_status text,
  days_to_due integer,
  days_left_in_grace integer,
  stage text,
  link_path text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_c_lead integer;
  v_l_lead integer;
  v_grace integer;
  v_maturity boolean;
  v_l record;
  v_q record;
  v_prev record;
  v_next record;
  v_last integer;
  v_paid bigint;
  v_total bigint;
  v_amount bigint;
  v_gu date;
begin
  if p_today is null then
    raise exception 'reminder date is required' using errcode = '22004';
  end if;
  if p_today is distinct from public.manila_today() then
    raise exception 'reminders are evaluated for Manila today (%) only', public.manila_today()
      using errcode = '22023';
  end if;
  select s.contribution_lead_days, s.loan_lead_days, s.grace_period_days,
         s.overdue_on_maturity_balance
    into v_c_lead, v_l_lead, v_grace, v_maturity
    from public.system_settings s where s.id;

  -- Contribution schedule items (official status from contribution_schedule_item_details).
  return query
    select d.member_id,
           'contribution'::text,
           d.id,
           to_char(d.due_date, '"SCH-"YYYYMMDD'),
           null::integer,
           d.due_date,
           d.grace_until,
           d.amount_due_centavos,
           d.amount_allocated_centavos,
           (d.amount_due_centavos - d.amount_allocated_centavos)::bigint,
           null::bigint, null::bigint, null::bigint,
           d.status,
           rs.rstatus,
           (d.due_date - p_today)::integer,
           case when rs.rstatus = 'grace_period' then (d.grace_until - p_today)::integer end,
           case
             when d.status = 'overdue' and p_today > d.grace_until
                  and p_today <= d.grace_until + 7 then 'overdue'
             when d.status in ('unpaid', 'partially_paid') then
               case
                 when p_today = d.grace_until and d.grace_until > d.due_date then 'grace_last_day'
                 when p_today = d.due_date + 1 and d.due_date + 1 <= d.grace_until then 'grace'
                 when p_today = d.due_date then 'due_today'
                 when v_c_lead > 0 and p_today = d.due_date - v_c_lead then 'lead'
               end
           end,
           '/portal/contributions'::text
      from public.contribution_schedule_item_details d
      join public.members m on m.id = d.member_id
      cross join lateral (
        select case
                 when d.status = 'overdue' then 'overdue'
                 when p_today < d.due_date then 'upcoming'
                 when p_today = d.due_date then 'due_today'
                 else 'grace_period'
               end as rstatus
      ) rs
     where (p_member_id is null or d.member_id = p_member_id)
       and m.status = 'active'
       -- D35(1): not for items that were already unpayable when the member became active again.
       and not exists (select 1 from public.member_reactivations x
                        where x.member_id = d.member_id and x.reactivated_on > d.grace_until)
       and d.amount_allocated_centavos < d.amount_due_centavos
       and d.status in ('unpaid', 'partially_paid', 'overdue')
       and d.due_date <= p_today + 31
       and d.grace_until >= p_today - 30;

  -- Loans: released, not fully paid (any member status).
  for v_l in
    select l.id, l.loan_code, l.member_id, l.status, l.monthly_rate_percent,
           l.day_count_convention, s.principal_outstanding_centavos, s.unpaid_interest_centavos,
           s.interest_carry_num, s.interest_carry_den, s.accrued_from
      from public.loans l
      join public.loan_state s on s.loan_id = l.id
     where l.status in ('released', 'active', 'partially_paid', 'overdue')
       and (p_member_id is null or l.member_id = p_member_id)
     order by l.loan_code
  loop
    -- = loan_quote(loan, p_today): accrued interest (posted unpaid + accrued since the last
    -- posting, rounded half-up with the stored carry) and the payoff.
    select c.unpaid_interest_after into v_q
      from public.loans_compute_payment(v_l.principal_outstanding_centavos,
             v_l.unpaid_interest_centavos, v_l.interest_carry_num, v_l.interest_carry_den,
             v_l.accrued_from, greatest(p_today, v_l.accrued_from), 0,
             v_l.monthly_rate_percent, v_l.day_count_convention) c;
    v_total := v_l.principal_outstanding_centavos + v_q.unpaid_interest_after;
    continue when v_total <= 0;

    select max(r.installment_no) into v_last
      from public.loan_reminder_schedule r where r.loan_id = v_l.id;
    select coalesce(sum(a.interest_paid_centavos), 0)::bigint into v_paid
      from public.repayment_allocations a
      join public.loan_repayments r on r.id = a.repayment_id
     where r.loan_id = v_l.id and r.status = 'verified' and r.paid_on <= p_today;

    member_id := v_l.member_id;
    kind := 'loan';
    entity_id := v_l.id;
    entity_ref := v_l.loan_code;
    scheduled_amount_centavos := null;
    amount_paid_centavos := null;
    principal_outstanding_centavos := v_l.principal_outstanding_centavos;
    accrued_interest_centavos := v_q.unpaid_interest_after;
    total_outstanding_centavos := v_total;
    official_status := v_l.status::text;
    link_path := '/portal/loans/' || v_l.id;

    -- Latest passed reminder date while its D19 obligation is not covered.
    select r.installment_no, r.due_date into v_prev
      from public.loan_reminder_schedule r
     where r.loan_id = v_l.id and r.due_date < p_today
     order by r.installment_no desc limit 1;
    if found then
      v_gu := v_prev.due_date + v_grace;
      if v_prev.installment_no = v_last and v_maturity then
        v_amount := v_total;
      else
        v_amount := greatest(0,
          public.loan_interest_obligation(v_l.id, v_prev.due_date) - v_paid);
      end if;
      if v_amount > 0 then
        installment_no := v_prev.installment_no;
        due_date := v_prev.due_date;
        grace_until := v_gu;
        amount_due_centavos := v_amount;
        reminder_status := case when p_today <= v_gu then 'grace_period' else 'overdue' end;
        days_to_due := (v_prev.due_date - p_today)::integer;
        days_left_in_grace := case when p_today <= v_gu then (v_gu - p_today)::integer end;
        stage := case
          when p_today > v_gu and p_today <= v_gu + 7 then 'overdue'
          when p_today = v_gu and v_gu > v_prev.due_date then 'grace_last_day'
          when p_today = v_prev.due_date + 1 and v_prev.due_date + 1 <= v_gu then 'grace'
        end;
        return next;
      end if;
    end if;

    -- Next reminder date: interest needed to be current on that date (final: the payoff).
    select r.installment_no, r.due_date into v_next
      from public.loan_reminder_schedule r
     where r.loan_id = v_l.id and r.due_date >= p_today
     order by r.installment_no limit 1;
    if found then
      select c.unpaid_interest_after into v_q
        from public.loans_compute_payment(v_l.principal_outstanding_centavos,
               v_l.unpaid_interest_centavos, v_l.interest_carry_num, v_l.interest_carry_den,
               v_l.accrued_from, greatest(v_next.due_date, v_l.accrued_from), 0,
               v_l.monthly_rate_percent, v_l.day_count_convention) c;
      if v_next.installment_no = v_last and v_maturity then
        v_amount := v_q.unpaid_interest_after + v_l.principal_outstanding_centavos;
      else
        v_amount := v_q.unpaid_interest_after;
      end if;
      if v_amount > 0 then
        installment_no := v_next.installment_no;
        due_date := v_next.due_date;
        grace_until := v_next.due_date + v_grace;
        amount_due_centavos := v_amount;
        reminder_status := case when p_today = v_next.due_date then 'due_today' else 'upcoming' end;
        days_to_due := (v_next.due_date - p_today)::integer;
        days_left_in_grace := null;
        stage := case
          when p_today = v_next.due_date then 'due_today'
          when v_l_lead > 0 and p_today = v_next.due_date - v_l_lead then 'lead'
        end;
        return next;
      end if;
    end if;
  end loop;
end;
$$;

comment on function public.reminder_items(date, uuid) is
  'INTERNAL (D29/D30/D35). The single source of reminder state: contribution schedule items not '
  'fully allocated (ACTIVE members only; not items whose grace ended before the member''s latest '
  'reactivation; official D27 status) and released loans with an amount due (D19), with reminder '
  'status, days to due / left in grace and the stage due on p_today (must be Manila today). '
  'Read-only.';

-- ---------------------------------------------------------------------------
-- Text helpers (internal)
-- ---------------------------------------------------------------------------
create function public.reminder_status_label(p_status text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_status
    when 'unpaid' then 'Unpaid'
    when 'partially_paid' then 'Partially Paid'
    when 'overdue' then 'Overdue'
    when 'paid' then 'Paid'
    when 'paid_in_advance' then 'Paid in Advance'
    when 'released' then 'Released'
    when 'active' then 'Active'
    else initcap(replace(coalesce(p_status, ''), '_', ' '))
  end;
$$;

create function public.reminder_days(p_n integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_n || case when p_n = 1 then ' day' else ' days' end;
$$;

-- ---------------------------------------------------------------------------
-- Daily job (internal)
-- ---------------------------------------------------------------------------
create function public.run_daily_reminders(p_today date default public.manila_today())
returns table (
  as_of date,
  member_notifications integer,
  admin_notifications integer
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_today date := coalesce(p_today, public.manila_today());
  v_set record;
  v_m uuid;
  v_r record;
  v_n integer := 0;
  v_a integer := 0;
  v_title text;
  v_body text;
  v_sev public.notification_severity;
  v_label text;
  v_paid_note text;
  v_details text;
  v_due_soon integer;
  v_in_grace integer;
  v_new_overdue integer;
  v_loans integer;
begin
  if v_today is distinct from public.manila_today() then
    raise exception 'reminders run for Manila today (%) only', public.manila_today()
      using errcode = '22023';
  end if;
  select s.* into v_set from public.system_settings s where s.id;

  as_of := v_today;
  member_notifications := 0;
  admin_notifications := 0;
  if not v_set.reminders_enabled then
    return next;
    return;
  end if;

  -- Tracking items must exist before they can be reminded (same call as every schedule reader).
  if v_set.contribution_reminders_enabled or v_set.admin_schedule_digest_enabled then
    for v_m in
      select m.id from public.members m
       where m.status = 'active'
       order by m.id
    loop
      perform public.ensure_contribution_schedule_internal(v_m,
        (v_today + interval '12 months')::date);
    end loop;
  end if;

  for v_r in
    select r.* from public.reminder_items(v_today, null) r
     where r.stage is not null
     order by r.member_id, r.due_date, r.kind, r.entity_ref
  loop
    if v_r.kind = 'contribution' then
      continue when not v_set.contribution_reminders_enabled;
      -- Wording strictly from the OFFICIAL item status.
      continue when v_r.stage = 'overdue' and v_r.official_status <> 'overdue';
      continue when v_r.stage <> 'overdue'
                and v_r.official_status not in ('unpaid', 'partially_paid');
      v_label := public.reminder_status_label(v_r.official_status);
      v_paid_note := case when v_r.amount_paid_centavos > 0
        then format(' (%s of %s already applied)', public.notification_peso(v_r.amount_paid_centavos),
                    public.notification_peso(v_r.scheduled_amount_centavos))
        else '' end;
      if v_r.stage = 'lead' then
        v_sev := 'info';
        v_title := 'Contribution due in ' || public.reminder_days(v_r.days_to_due);
        v_body := format('Your scheduled contribution of %s is due on %s. Status: %s%s; amount '
          || 'still due: %s. The grace period ends on %s.',
          public.notification_peso(v_r.scheduled_amount_centavos),
          public.notification_date(v_r.due_date), v_label, v_paid_note,
          public.notification_peso(v_r.amount_due_centavos),
          public.notification_date(v_r.grace_until));
      elsif v_r.stage = 'due_today' then
        v_sev := 'action';
        v_title := 'Contribution due today';
        v_body := format('Your scheduled contribution of %s is due today (%s). Status: %s%s; '
          || 'amount still due: %s. It can still be paid until the grace period ends on %s.',
          public.notification_peso(v_r.scheduled_amount_centavos),
          public.notification_date(v_r.due_date), v_label, v_paid_note,
          public.notification_peso(v_r.amount_due_centavos),
          public.notification_date(v_r.grace_until));
      elsif v_r.stage = 'grace' then
        v_sev := 'action';
        v_title := 'Contribution in grace period';
        v_body := format('Your contribution due on %s is not fully paid. Status: %s%s; amount '
          || 'still due: %s. The grace period ends on %s (%s left). After that the item becomes '
          || 'Overdue and can no longer be paid.',
          public.notification_date(v_r.due_date), v_label, v_paid_note,
          public.notification_peso(v_r.amount_due_centavos),
          public.notification_date(v_r.grace_until),
          public.reminder_days(v_r.days_left_in_grace + 1));
      elsif v_r.stage = 'grace_last_day' then
        v_sev := 'action';
        v_title := 'Last day of the grace period';
        v_body := format('Today (%s) is the last day of the grace period for your contribution '
          || 'due on %s. Status: %s%s; amount still due: %s. After today the item becomes Overdue '
          || 'and can no longer be paid.',
          public.notification_date(v_r.grace_until), public.notification_date(v_r.due_date),
          v_label, v_paid_note, public.notification_peso(v_r.amount_due_centavos));
      else
        v_sev := 'info';
        v_title := 'Contribution overdue';
        v_body := format('Your contribution of %s due on %s was not fully paid by the end of its '
          || 'grace period (%s). Status: %s (%s unpaid). This item can no longer be paid and stays '
          || 'on your record as Overdue. Your next contribution payment will be applied to your '
          || 'next eligible schedule item. No penalty or fee applies.',
          public.notification_peso(v_r.scheduled_amount_centavos),
          public.notification_date(v_r.due_date), public.notification_date(v_r.grace_until),
          v_label, public.notification_peso(v_r.amount_due_centavos));
      end if;
      v_n := v_n + public.notify_member(v_r.member_id, 'schedules', v_sev,
        'contrib_reminder:' || v_r.entity_id || ':' || v_r.stage, v_title, v_body,
        'contribution_schedule_item', v_r.entity_id, v_r.entity_ref, v_r.link_path, v_label);
    else
      continue when not v_set.loan_reminders_enabled;
      v_details := format('Outstanding principal: %s; accrued interest to %s: %s; total '
        || 'outstanding: %s.',
        public.notification_peso(v_r.principal_outstanding_centavos),
        public.notification_date(v_today),
        public.notification_peso(v_r.accrued_interest_centavos),
        public.notification_peso(v_r.total_outstanding_centavos));
      if v_r.stage = 'lead' then
        v_sev := 'info';
        v_title := format('Loan %s: payment reminder in %s', v_r.entity_ref,
          public.reminder_days(v_r.days_to_due));
        v_body := format('Loan %s reminder date: %s. Amount due by then: %s. %s',
          v_r.entity_ref, public.notification_date(v_r.due_date),
          public.notification_peso(v_r.amount_due_centavos), v_details);
      elsif v_r.stage = 'due_today' then
        v_sev := 'action';
        v_title := format('Loan %s: payment reminder today', v_r.entity_ref);
        v_body := format('Loan %s reminder date: today (%s). Amount due: %s. %s',
          v_r.entity_ref, public.notification_date(v_r.due_date),
          public.notification_peso(v_r.amount_due_centavos), v_details);
      elsif v_r.stage in ('grace', 'grace_last_day') then
        v_sev := 'action';
        v_title := case when v_r.stage = 'grace'
          then format('Loan %s: reminder date passed', v_r.entity_ref)
          else format('Loan %s: last day of the grace period', v_r.entity_ref) end;
        v_body := format('Loan %s reminder date: %s. The amount due for that date is not yet '
          || 'covered. Amount due: %s, by %s (end of the grace period) to keep the loan current. %s',
          v_r.entity_ref, public.notification_date(v_r.due_date),
          public.notification_peso(v_r.amount_due_centavos),
          public.notification_date(v_r.grace_until), v_details);
      else
        v_sev := 'action';
        v_title := format('Loan %s: payment overdue', v_r.entity_ref);
        v_body := format('Loan %s reminder date: %s. The amount due was not covered by the end '
          || 'of the grace period (%s). Amount due now: %s. %s',
          v_r.entity_ref, public.notification_date(v_r.due_date),
          public.notification_date(v_r.grace_until),
          public.notification_peso(v_r.amount_due_centavos), v_details);
      end if;
      v_n := v_n + public.notify_member(v_r.member_id, 'loans', v_sev,
        'loan_reminder:' || v_r.entity_id || ':' || to_char(v_r.due_date, 'YYYY-MM-DD') || ':'
          || v_r.stage,
        v_title, v_body, 'loan', v_r.entity_id, v_r.entity_ref, v_r.link_path,
        public.reminder_status_label(v_r.official_status));
    end if;
  end loop;

  if v_set.admin_schedule_digest_enabled then
    select count(*) filter (where r.kind = 'contribution' and r.days_to_due between 0
                              and v_set.contribution_lead_days)::integer,
           count(*) filter (where r.kind = 'contribution'
                              and r.reminder_status = 'grace_period')::integer,
           count(*) filter (where r.kind = 'contribution' and r.official_status = 'overdue'
                              and r.grace_until = v_today - 1)::integer,
           count(distinct r.entity_id) filter (where r.kind = 'loan'
                              and r.reminder_status in ('grace_period', 'overdue'))::integer
      into v_due_soon, v_in_grace, v_new_overdue, v_loans
      from public.reminder_items(v_today, null) r;
    if v_due_soon + v_in_grace + v_new_overdue + v_loans > 0 then
      v_a := public.notify_admins('schedules', 'info',
        'admin_schedule_digest:' || to_char(v_today, 'YYYY-MM-DD'),
        'Contribution schedules & loan reminders – ' || public.notification_date(v_today),
        format('Contribution schedule items due within %s (incl. today): %s. In grace period: %s. '
          || 'Newly overdue (grace ended yesterday): %s. Loans with an uncovered amount due after '
          || 'a reminder date: %s. Contribution counts cover active members only (inactive and '
          || 'suspended members'' items are listed in the schedule views and reports).',
          public.reminder_days(v_set.contribution_lead_days), v_due_soon, v_in_grace,
          v_new_overdue, v_loans),
        null, null, null, '/admin/contributions', 'Daily digest');
    end if;
  end if;

  member_notifications := v_n;
  admin_notifications := v_a;
  return next;
end;
$$;

comment on function public.run_daily_reminders(date) is
  'INTERNAL (pg_cron reminders-daily; no API role). Creates the day''s D29 reminder notifications '
  'from reminder_items (de-duplicated by event key) and the admin digest. Informational only.';

-- ---------------------------------------------------------------------------
-- Read RPCs
-- ---------------------------------------------------------------------------
create function public.my_reminders()
returns table (
  member_id uuid,
  kind text,
  entity_id uuid,
  entity_ref text,
  installment_no integer,
  due_date date,
  grace_until date,
  scheduled_amount_centavos bigint,
  amount_paid_centavos bigint,
  amount_due_centavos bigint,
  principal_outstanding_centavos bigint,
  accrued_interest_centavos bigint,
  total_outstanding_centavos bigint,
  official_status text,
  reminder_status text,
  days_to_due integer,
  days_left_in_grace integer,
  stage text,
  link_path text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_member uuid := public.current_member_id();
  v_today date := public.manila_today();
begin
  if v_member is null then
    return;
  end if;
  if exists (select 1 from public.members m where m.id = v_member and m.status = 'active') then
    perform public.ensure_contribution_schedule_internal(v_member,
      (v_today + interval '12 months')::date);
  end if;
  return query
    select r.* from public.reminder_items(v_today, v_member) r
     order by r.due_date, r.kind, r.entity_ref;
end;
$$;

comment on function public.my_reminders() is
  'D29/D30: the signed-in member''s own reminders (contribution items while ACTIVE, open loans), '
  'nearest due date first. Same source as the daily reminder notifications. Read-only for money.';

create function public.member_reminders(p_member_id uuid)
returns table (
  member_id uuid,
  kind text,
  entity_id uuid,
  entity_ref text,
  installment_no integer,
  due_date date,
  grace_until date,
  scheduled_amount_centavos bigint,
  amount_paid_centavos bigint,
  amount_due_centavos bigint,
  principal_outstanding_centavos bigint,
  accrued_interest_centavos bigint,
  total_outstanding_centavos bigint,
  official_status text,
  reminder_status text,
  days_to_due integer,
  days_left_in_grace integer,
  stage text,
  link_path text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_today date := public.manila_today();
begin
  if not public.is_admin() then
    raise exception 'only administrators can view another member''s reminders'
      using errcode = '42501';
  end if;
  if p_member_id is null then
    raise exception 'member is required' using errcode = '22004';
  end if;
  if exists (select 1 from public.members m where m.id = p_member_id and m.status = 'active') then
    perform public.ensure_contribution_schedule_internal(p_member_id,
      (v_today + interval '12 months')::date);
  end if;
  return query
    select r.* from public.reminder_items(v_today, p_member_id) r
     order by r.due_date, r.kind, r.entity_ref;
end;
$$;

comment on function public.member_reminders(uuid) is
  'Admins only (D29/D30): a member''s reminders exactly as the member sees them (my_reminders).';

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke execute on function public.reminder_items(date, uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.run_daily_reminders(date)
  from public, anon, authenticated, service_role;
revoke execute on function public.reminder_status_label(text)
  from public, anon, authenticated, service_role;
revoke execute on function public.reminder_days(integer)
  from public, anon, authenticated, service_role;
revoke execute on function public.my_reminders() from public, anon, authenticated, service_role;
revoke execute on function public.member_reminders(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.my_reminders() to authenticated;
grant execute on function public.member_reminders(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Daily job: 16:15 UTC = 00:15 Asia/Manila, after overdue-daily (00:05). Guarded like S25.
-- ---------------------------------------------------------------------------
do $cron$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron with schema pg_catalog;
      perform cron.schedule('reminders-daily', '15 16 * * *',
                            'select public.run_daily_reminders()');
    exception when others then
      raise notice 'pg_cron could not be set up (%); run public.run_daily_reminders() daily',
        sqlerrm;
    end;
  else
    raise notice 'pg_cron is not available; run public.run_daily_reminders() daily';
  end if;
end;
$cron$;
