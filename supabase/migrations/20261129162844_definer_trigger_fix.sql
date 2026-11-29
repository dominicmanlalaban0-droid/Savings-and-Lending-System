-- S32-FIX · Commit-time trigger functions run as the table owner (SECURITY DEFINER).
--
-- Bug (found by the S37 audit): calculate_profit_shares() called through PostgREST with an
-- admin JWT failed at COMMIT with `42501 permission denied for function profit_ratio`.
-- A DEFERRABLE INITIALLY DEFERRED constraint trigger fires at commit, after the SECURITY
-- DEFINER RPC has returned, so its function executes as the session role (`authenticated`).
-- That role has no EXECUTE on the internal helpers (revoked on purpose) and its RLS view of the
-- books may hide rows from an integrity check. pgTAP missed it because tests run as the owner.
--
-- Fix: `create or replace` each affected trigger function with SECURITY DEFINER and
-- `set search_path = ''` (all names already fully qualified). Each body is byte-for-byte the
-- currently deployed body (copied from pg_proc.prosrc); only the security mode changes. EXECUTE
-- on the trigger functions and on every internal helper stays revoked from public / anon /
-- authenticated / service_role (re-asserted below; trigger firing needs no EXECUTE grant, and a
-- trigger function cannot be called directly).
--
-- Sweep (every user trigger in public / audit, catalogue query on pg_trigger/pg_proc):
--
-- A. DEFERRABLE / INITIALLY DEFERRED constraint triggers (fire at COMMIT as `authenticated`):
--   public.profit_share_runs_verify            (profit_share_runs)      FIXED: calls revoked
--       helpers profit_ratio() and profit_eligible_units() → the reported 42501.
--   public.profit_share_runs_verify_posting    (profit_share_runs)      FIXED: reads lines,
--       credits under the caller's RLS; must check the full books, not the caller's view.
--   public.loans_check_release_complete        (loans)                  FIXED: reads ledger,
--       loan_reminder_schedule, loan_state under the caller's RLS.
--   public.loan_applications_have_loan         (loan_applications)      FIXED: fires for
--       member-submitted applications too; reads loans under the caller's RLS.
--   public.loan_repayments_check_allocated     (loan_repayments)        FIXED: RLS-dependent.
--   public.repayment_allocations_check_applied (repayment_allocations)  FIXED: RLS-dependent.
--   public.financial_transactions_check_contribution_link  (financial_transactions) FIXED.
--   public.financial_transactions_check_loan_release_link  (financial_transactions) FIXED.
--   public.financial_transactions_check_loan_repayment_link (financial_transactions) FIXED.
--       (All RLS-dependent: under a narrower RLS view these "row exists" checks could fail
--       spuriously; as definer they always check the full books.)
--   public.fund_transfers_check_pair                    LEFT AS-IS: already SECURITY DEFINER (S28).
--   public.financial_transactions_check_fund_transfer_link  LEFT AS-IS: already SECURITY DEFINER.
--
-- B. Immediate (non-deferred) SECURITY INVOKER trigger functions that call a helper revoked
--    from `authenticated` — LEFT AS-IS: they fire inside the statement, i.e. inside the
--    SECURITY DEFINER RPC (current_user = owner). `authenticated` has no table-level INSERT /
--    UPDATE on any public table, and its column-level grants (members, financial_accounts,
--    profiles, system_settings, membership_applications INSERT) reach no such trigger
--    (membership_applications_before_update fires on UPDATE only, which API roles lack):
--   contributions_before_insert / _before_update (contributions_check_ledger_link),
--   contributions_eligible_reversal_guard (member_component_floor),
--   late_posted_transactions_before_insert / _before_update (manila_date, late_posting_target,
--   late_postings_assign), loan_repayments_before_insert, loans_repayment_status_guard
--   (loan_posting_active), loan_state_guard, repayment_allocations_before_insert
--   (loan_posting_active, loans_compute_payment), loans_before_update
--   (loan_status_transition_allowed), loans_self_approved_guard, loans_self_released_guard,
--   profit_share_credits_before_insert (profile_is_borrower), membership_applications_before_update
--   (finalize_application_approval), profit_share_runs_before_insert (profit_basis_days),
--   profit_share_runs_before_update (profit_share_self_approved), profit_sharing_periods_before_update
--   (profit_period_snapshot), withdrawal_allocations_before_insert (post_verified_contribution).
--
-- C. All other trigger functions — LEFT AS-IS: immediate, and call no revoked helper (or are
--    already SECURITY DEFINER, e.g. audit.log_change, handle_new_user,
--    contributions_allocate_schedule, fund_transfers_before_insert, profit_late_posting_flag,
--    membership_applications_before_insert).
--
-- Regression guards: supabase/tests/30_definer_trigger_fix.test.sql (each fixed path as
-- `set local role authenticated` with admin claims, forced to commit-time checks) and
-- scripts/check-admin-flows.mjs (`npm run test:api-flows`, real PostgREST calls).

create or replace function public.financial_transactions_check_contribution_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.source_table = 'public.contributions' and not exists (
    select 1 from public.contributions c
     where c.id = new.source_id and c.ledger_transaction_id = new.id
  ) then
    raise exception 'ledger transaction % has no contribution linked to it', new.txn_code
      using errcode = '23503';
  end if;
  return null;
end;
$$;

create or replace function public.financial_transactions_check_loan_release_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.loans l
     where l.id = new.source_id
       and l.status not in ('pending', 'approved', 'rejected')
       and l.principal_centavos = new.amount_centavos
       and l.member_id = new.member_id
       and l.loan_date = new.txn_date
  ) then
    raise exception 'ledger transaction % has no released loan linked to it', new.txn_code
      using errcode = '23503';
  end if;
  return null;
end;
$$;

create or replace function public.financial_transactions_check_loan_repayment_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.loan_repayments r
     where r.id = new.source_id
       and r.ledger_transaction_id = new.id
       and r.amount_centavos = new.amount_centavos
       and r.account_id = new.account_id
       and r.paid_on = new.txn_date
       and r.member_id = new.member_id
  ) then
    raise exception 'ledger transaction % has no loan repayment linked to it', new.txn_code
      using errcode = '23503';
  end if;
  return null;
end;
$$;

create or replace function public.loan_applications_have_loan()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.loans l where l.application_id = new.id) then
    raise exception 'loan application % has no loan', new.application_code
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create or replace function public.loan_repayments_check_allocated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.repayment_allocations a where a.repayment_id = new.id
  ) then
    raise exception 'loan repayment % has no allocation', new.repayment_code
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create or replace function public.loans_check_release_complete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
begin
  select l.* into v_loan from public.loans l where l.id = new.id;
  if (
    select count(*) from public.financial_transactions t
     where t.txn_type = 'loan_release' and t.source_id = v_loan.id
       and t.approval_status = 'approved' and t.direction = 'out'
       and t.amount_centavos = v_loan.principal_centavos
       and t.member_id = v_loan.member_id and t.txn_date = v_loan.loan_date
  ) <> 1 then
    raise exception 'loan % was released without its ledger disbursement', v_loan.loan_code
      using errcode = '23514';
  end if;
  if (select count(*) from public.loan_reminder_schedule r where r.loan_id = v_loan.id)
       <> v_loan.term_months
     or (select max(r.due_date) from public.loan_reminder_schedule r where r.loan_id = v_loan.id)
       is distinct from v_loan.due_date then
    raise exception 'loan % was released without its full reminder schedule', v_loan.loan_code
      using errcode = '23514';
  end if;
  if not exists (select 1 from public.loan_state s where s.loan_id = v_loan.id) then
    raise exception 'loan % was released without its interest state', v_loan.loan_code
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create or replace function public.profit_share_runs_verify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r public.profit_share_runs%rowtype;
  v_ok boolean;
begin
  select * into v_r from public.profit_share_runs where id = new.id;
  with l as (
    select * from public.profit_share_lines where run_id = v_r.id
  ), e as (
    select * from l where eligibility_status = 'eligible'
  )
  select
    (select count(*) from l) = v_r.member_count
    and (select count(*) from e) = v_r.eligible_count
    and (select coalesce(sum(units.u), 0) from (select eligible_units as u from e) units)
        = v_r.total_eligible_units
    and (select coalesce(sum(final_share_centavos), 0) from l) = v_r.distributable_centavos
    and (select coalesce(sum(rounding_adjustment_centavos), 0) from l)
        = v_r.distributable_centavos - (select coalesce(sum(floor_share_centavos), 0) from l)
    and not exists (
      select 1 from e
       where floor_share_centavos::numeric
               <> div(v_r.distributable_centavos::numeric * eligible_units, v_r.total_eligible_units)
          or share_remainder
               <> mod(v_r.distributable_centavos::numeric * eligible_units, v_r.total_eligible_units)
          or weight <> public.profit_ratio(eligible_units, v_r.total_eligible_units)
          or raw_share <> public.profit_ratio(v_r.distributable_centavos::numeric * eligible_units,
                                               v_r.total_eligible_units)
    )
    and not exists (
      select 1 from l
       where eligible_amount <> public.profit_ratio(eligible_units, v_r.basis_days)
    )
    -- one line per member, each with the units recomputed from the books
    and v_r.member_count = (select count(*) from public.members)
    and not exists (
      select 1 from l
       where l.eligible_units <> public.profit_eligible_units(l.member_id, v_r.basis,
               (v_r.rules ->> 'period_start')::date, (v_r.rules ->> 'cutoff_date')::date)
    )
    -- largest remainder: no unadjusted line outranks an adjusted one (ties → lowest code)
    and not exists (
      select 1 from e x join e y on true
       where x.rounding_adjustment_centavos = 1 and y.rounding_adjustment_centavos = 0
         and (y.share_remainder > x.share_remainder
              or (y.share_remainder = x.share_remainder
                  and (y.member_code collate "C") < (x.member_code collate "C")))
    )
    into v_ok;
  if not coalesce(v_ok, false) then
    raise exception 'profit-share run % does not reconcile (Σ shares, rounding or totals)',
      v_r.run_no using errcode = '23514';
  end if;
  return null;
end;
$$;

create or replace function public.profit_share_runs_verify_posting()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r public.profit_share_runs%rowtype;
  v_ok boolean;
begin
  select * into v_r from public.profit_share_runs where id = new.id;
  if v_r.status <> 'posted' then
    return null;
  end if;
  with l as (
    select l.member_id, l.final_share_centavos
      from public.profit_share_lines l
     where l.run_id = v_r.id and l.final_share_centavos > 0
  ), k as (
    select k.member_id, k.amount_centavos
      from public.profit_share_credits k
     where k.run_id = v_r.id and k.reverses_credit_id is null
  )
  select not exists (
           select 1 from l full join k on k.member_id = l.member_id
            where l.member_id is null or k.member_id is null
               or l.final_share_centavos <> k.amount_centavos)
     and (select coalesce(sum(k.amount_centavos), 0) from k) = v_r.distributable_centavos
    into v_ok;
  if not coalesce(v_ok, false) then
    raise exception 'posted profit-share run % does not reconcile with its credits', v_r.run_no
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create or replace function public.repayment_allocations_check_applied()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last public.repayment_allocations%rowtype;
  v_status public.loan_status;
begin
  select a.* into v_last
    from public.repayment_allocations a
    join public.loan_repayments r on r.id = a.repayment_id
   where a.loan_id = new.loan_id
   order by r.posting_seq desc
   limit 1;
  if not exists (
    select 1 from public.loan_state s
     where s.loan_id = new.loan_id
       and s.principal_outstanding_centavos = v_last.principal_after
       and s.unpaid_interest_centavos = v_last.unpaid_interest_after
       and s.interest_carry_num = v_last.carry_num
       and s.interest_carry_den = v_last.carry_den
       and s.accrued_from = v_last.accrued_to
  ) then
    raise exception 'loan state was not advanced by its latest allocation' using errcode = '23514';
  end if;
  select l.status into v_status from public.loans l where l.id = new.loan_id;
  if (v_status = 'fully_paid')
     <> (v_last.principal_after = 0 and v_last.unpaid_interest_after = 0) then
    raise exception 'loan status % does not match its balance after the latest repayment',
      v_status using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke execute on function
  public.financial_transactions_check_contribution_link(),
  public.financial_transactions_check_loan_release_link(),
  public.financial_transactions_check_loan_repayment_link(),
  public.loan_applications_have_loan(),
  public.loan_repayments_check_allocated(),
  public.loans_check_release_complete(),
  public.profit_share_runs_verify(),
  public.profit_share_runs_verify_posting(),
  public.repayment_allocations_check_applied(),
  public.profit_ratio(numeric, numeric),
  public.profit_eligible_units(uuid, public.profit_basis, date, date)
  from public, anon, authenticated, service_role;
