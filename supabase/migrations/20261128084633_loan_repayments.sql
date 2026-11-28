-- S23 · Repayment recording, member submissions & interest-first allocation
-- (spec §4 M5, §11; decisions D1, D2 revised, D3, D4, D6, D7, D12, D14, D15, D16, D17, D18).
--
--   * public.loans_accrue_exact(principal, rate_percent, from, to, convention) → (num, den)
--       Exact rational interest in centavos for the days in [from, to) — the SQL twin of
--       src/lib/loans accrueExact(): `actual_days_in_month` (default, D14) = monthly rate ÷ days
--       in that day's calendar month, `actual_365` = monthly rate × 12 ÷ 365, `thirty_day` =
--       monthly rate ÷ 30. The rate is the loan's exact numeric percent (rate_percent / 100).
--       Result gcd-reduced with den > 0 (0 = 0/1). Internal (no API role may execute it).
--   * public.round_half_up(num, den) — half-up, ties away from zero (= src/lib/money
--       roundHalfUp, D7).
--   * public.loans_compute_payment(state…, to, amount, rate, convention)
--       The SQL twin of postPayment()/postInterest(): posted = roundHalfUp(exact + carry)
--       (0 when exact + carry < 0), carry := exact + carry − posted (D15), owed = unpaid +
--       posted, interest paid first, then principal (D3); amount 0 = a posting without payment
--       (statement/quote basis); amount > owed interest + principal → rejected (D3). Pure.
--   * public.loan_repayments — one VERIFIED repayment of a released loan (admin-recorded or a
--       verified member submission): amount (bigint centavos), paid_on, method, fund location,
--       reference, the approved ledger receipt it posted, per-loan posting_seq. Immutable.
--   * public.repayment_allocations — how that repayment was applied: interest posted (accrued
--       [accrued_from, accrued_to) on the outstanding principal, rounded with the carry),
--       interest paid, principal paid, unpaid interest / principal after, exact carry num/den.
--       Immutable. D6: interest_paid_centavos is the loan-interest INCOME of the repayment
--       (profit, S30); the ledger row itself is category 'none' because one ledger row carries
--       both principal (not income) and interest — the income split lives here.
--   * public.loan_repayment_submissions — a member's "I paid my loan" notice (mirrors S15):
--       member derived from the caller, active member, own active / partially paid / overdue
--       loan, optional receipt in the S15 `payment-receipts` bucket under the caller's uid.
--       PENDING submissions have ZERO effect (no ledger row, no repayment, no state change).
--   * public.record_loan_repayment(...)               — admins: record + verify immediately.
--   * public.verify_loan_repayment_submission(...)    — admins: pending → verified (posts it).
--   * public.reject_loan_repayment_submission(...)    — admins: pending → rejected (no effect).
--   * public.submit_loan_repayment(...)               — members: pending submission only.
--
-- One transaction per posting (AGENTS money rule 4), in public.loan_post_repayment():
--   lock the loan FOR UPDATE and its loan_state FOR UPDATE → validate → compute the allocation
--   from the state → post ONE approved ledger row (txn_type loan_repayment, direction in,
--   category none, member, source public.loan_repayments) → insert the repayment → insert the
--   allocation → advance loan_state to the allocation's after-values → set the loan status:
--   principal = 0 and unpaid interest = 0 → fully_paid, otherwise partially_paid (also from
--   overdue; the overdue job, S25, re-evaluates). A fully paid loan accepts no more payments.
--
-- Dates: the payment date must be ≥ loan_state.accrued_from (the last posting date). Back-dating
-- before the last posting is refused because interest up to that date has already been posted
-- on the principal outstanding then; re-ordering postings would need a recalculation slice.
-- It must also be ≤ today (Asia/Manila). Several payments on one date are fine (later ones
-- accrue 0 days). Member submissions may carry an older date; the admin can override the date
-- when verifying (p_paid_on), still subject to the same rule.
--
-- Guards (BEFORE triggers fire for every role, including the table owner):
--   (a) loan_state UPDATE (tightens S22's loose owner-level path): S22's invariants (23514);
--       then only while the transaction-local marker `app.loan_posting` names this loan (set
--       only by loan_post_repayment), and
--       only to exactly the after-values of the loan's LATEST allocation, recomputed from the
--       OLD state with loans_compute_payment — so the state is always the replay of the posted
--       repayments (AGENTS money rule 5). Applying an allocation twice is impossible.
--   (b) repayment_allocations INSERT: marker; the repayment is the loan's latest; the current
--       state equals the previous allocation's after-values (or the release state); every field
--       equals loans_compute_payment(current state, paid_on, amount, loan rate, convention).
--   (c) loan_repayments INSERT: marker; verified by an admin; loan payable; member = borrower;
--       posting_seq = previous + 1; linked to an approved loan_repayment ledger row with the same
--       amount, account, date and member whose source is this repayment; a linked submission is
--       still pending for the same loan, member and amount. UPDATE/DELETE/TRUNCATE refused.
--   (d) Ledger: txn_type 'loan_repayment' ⇔ source_table 'public.loan_repayments' (so
--       record_transaction() can never post one); such a row is approved, in, category none, with
--       a member, inserted only under the marker. reverse_transaction() on it raises 55000:
--       reversing a repayment would leave the allocation/state applied — OUT OF SCOPE (a future
--       slice must unwind ledger + allocation + state together).
--   (e) loans with a loan_state (every released loan): → fully_paid needs the marker and a state
--       with principal 0 and unpaid interest 0; → partially_paid needs a posted repayment.
--   (f) Deferred (commit-time): every loan_repayment ledger row is linked back by its repayment;
--       every repayment has its allocation; after an allocation the loan_state equals the
--       loan's latest allocation and the status is fully_paid ⇔ principal = 0 and unpaid = 0.
--   Submissions: always inserted pending; only pending → verified (linked to its repayment, same
--   loan/member/amount) | rejected; member fields immutable; never deleted.
--
-- Security: RLS on every new table — a member reads only rows of their own loans, admins all,
-- anon nothing. No API role has INSERT/UPDATE/DELETE/TRUNCATE. All three tables audited.
-- Repayments are accepted from inactive/suspended borrowers too (money owed is still owed);
-- only new member SUBMISSIONS require an active member (S15 rule).

-- ---------------------------------------------------------------------------
-- Exact arithmetic helpers (internal)
-- ---------------------------------------------------------------------------
create function public.round_half_up(p_num numeric, p_den numeric)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_num numeric := p_num;
  v_den numeric := p_den;
  v_abs numeric;
  v_q numeric;
begin
  if v_num is null or v_den is null then
    raise exception 'round_half_up: arguments are required' using errcode = '22004';
  end if;
  if v_den = 0 then
    raise exception 'round_half_up: division by zero' using errcode = '22012';
  end if;
  if v_num <> trunc(v_num) or v_den <> trunc(v_den) then
    raise exception 'round_half_up: num and den must be integers' using errcode = '22023';
  end if;
  if v_den < 0 then
    v_num := -v_num;
    v_den := -v_den;
  end if;
  v_abs := abs(v_num);
  v_q := div(v_abs, v_den);
  if mod(v_abs, v_den) * 2 >= v_den then
    v_q := v_q + 1;
  end if;
  return case when v_num < 0 then -v_q else v_q end;
end;
$$;

comment on function public.round_half_up(numeric, numeric) is
  'Rounds the exact fraction num/den to an integer, half-up with ties away from zero (D7; = '
  'src/lib/money roundHalfUp). Internal.';

create function public.loans_accrue_exact(
  p_principal bigint,
  p_rate_percent numeric,
  p_from date,
  p_to date,
  p_convention text,
  out num numeric,
  out den numeric
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_scale integer;
  v_rate_num numeric;
  v_rate_den numeric;
  v_f_num numeric := 0;
  v_f_den numeric := 1;
  v_days integer;
  v_cursor date;
  v_first date;
  v_boundary date;
  v_seg_end date;
  v_dim integer;
  v_g numeric;
begin
  if p_principal is null or p_rate_percent is null or p_from is null or p_to is null
     or p_convention is null then
    raise exception 'loans_accrue_exact: arguments are required' using errcode = '22004';
  end if;
  if p_principal < 0 then
    raise exception 'principal must not be negative' using errcode = '22023';
  end if;
  if p_rate_percent < 0 then
    raise exception 'interest rate must not be negative' using errcode = '22023';
  end if;
  if p_from > p_to then
    raise exception 'accrual range is reversed: % > %', p_from, p_to using errcode = '22023';
  end if;
  if p_convention not in ('actual_days_in_month', 'actual_365', 'thirty_day') then
    raise exception 'unknown day-count convention: %', p_convention using errcode = '22023';
  end if;

  -- rate fraction per month = rate_percent / 100, exactly (numeric is an exact decimal).
  v_scale := scale(p_rate_percent);
  v_rate_den := ('1' || repeat('0', v_scale))::numeric;
  v_rate_num := trunc(p_rate_percent * v_rate_den);
  v_rate_den := v_rate_den * 100;

  v_days := p_to - p_from;
  if p_convention = 'actual_365' then
    v_f_num := v_days * 12;
    v_f_den := 365;
  elsif p_convention = 'thirty_day' then
    v_f_num := v_days;
    v_f_den := 30;
  else
    -- Σ over calendar-month segments of (days in segment) / (days in that month).
    v_cursor := p_from;
    while v_cursor < p_to loop
      v_first := make_date(extract(year from v_cursor)::integer,
                           extract(month from v_cursor)::integer, 1);
      v_boundary := (v_first + make_interval(months => 1))::date;
      v_seg_end := least(v_boundary, p_to);
      v_dim := v_boundary - v_first;
      v_f_num := v_f_num * v_dim + (v_seg_end - v_cursor) * v_f_den;
      v_f_den := v_f_den * v_dim;
      v_g := gcd(v_f_num, v_f_den);
      if v_g > 1 then
        v_f_num := div(v_f_num, v_g);
        v_f_den := div(v_f_den, v_g);
      end if;
      v_cursor := v_seg_end;
    end loop;
  end if;

  num := p_principal::numeric * v_rate_num * v_f_num;
  den := v_rate_den * v_f_den;
  if num = 0 then
    num := 0;
    den := 1;
    return;
  end if;
  v_g := gcd(num, den);
  num := div(num, v_g);
  den := div(den, v_g);
end;
$$;

comment on function public.loans_accrue_exact(bigint, numeric, date, date, text) is
  'Exact simple interest (centavos, rational num/den, gcd-reduced) on the principal for the days '
  'in [from, to) at rate_percent per month under the D14 convention (= src/lib/loans '
  'accrueExact). Internal.';

create function public.loans_compute_payment(
  p_principal bigint,
  p_unpaid_interest bigint,
  p_carry_num numeric,
  p_carry_den numeric,
  p_accrued_from date,
  p_to date,
  p_amount bigint,
  p_rate_percent numeric,
  p_convention text,
  out interest_posted bigint,
  out interest_paid bigint,
  out principal_paid bigint,
  out unpaid_interest_after bigint,
  out principal_after bigint,
  out carry_num numeric,
  out carry_den numeric,
  out days integer
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_e_num numeric;
  v_e_den numeric;
  v_w_num numeric;
  v_w_den numeric;
  v_g numeric;
  v_posted numeric;
  v_owed numeric;
begin
  if p_principal is null or p_unpaid_interest is null or p_carry_num is null
     or p_carry_den is null or p_accrued_from is null or p_to is null or p_amount is null then
    raise exception 'loans_compute_payment: arguments are required' using errcode = '22004';
  end if;
  if p_principal < 0 or p_unpaid_interest < 0 or p_carry_den <= 0 then
    raise exception 'loans_compute_payment: invalid loan state' using errcode = '22023';
  end if;
  if p_amount < 0 then
    raise exception 'payment amount must be positive' using errcode = '22023';
  end if;
  if p_to < p_accrued_from then
    raise exception 'the payment date % is before the last posting date % (back-dating before '
      'the last posting is not allowed)', p_to, p_accrued_from using errcode = '22023';
  end if;

  select a.num, a.den into v_e_num, v_e_den
    from public.loans_accrue_exact(p_principal, p_rate_percent, p_accrued_from, p_to,
                                   p_convention) a;

  -- exact + carry
  v_w_num := v_e_num * p_carry_den + p_carry_num * v_e_den;
  v_w_den := v_e_den * p_carry_den;
  v_g := gcd(v_w_num, v_w_den);
  if v_g > 1 then
    v_w_num := div(v_w_num, v_g);
    v_w_den := div(v_w_den, v_g);
  end if;

  -- Posting rounding: half-up, never negative (a negative value stays in the carry).
  v_posted := case when v_w_num < 0 then 0 else public.round_half_up(v_w_num, v_w_den) end;

  carry_num := v_w_num - v_posted * v_w_den;
  carry_den := v_w_den;
  if carry_num = 0 then
    carry_den := 1;
  else
    v_g := gcd(carry_num, carry_den);
    carry_num := div(carry_num, v_g);
    carry_den := div(carry_den, v_g);
  end if;

  v_owed := p_unpaid_interest::numeric + v_posted;
  if p_amount::numeric > v_owed + p_principal then
    raise exception 'overpayment: % centavos exceeds the total owed of % centavos on % (D3: '
      'overpayments are rejected)', p_amount, v_owed + p_principal, p_to using errcode = '22023';
  end if;

  interest_posted := v_posted::bigint;
  interest_paid := least(p_amount::numeric, v_owed)::bigint;
  principal_paid := p_amount - interest_paid;
  unpaid_interest_after := (v_owed - interest_paid)::bigint;
  principal_after := p_principal - principal_paid;
  days := p_to - p_accrued_from;
end;
$$;

comment on function public.loans_compute_payment(bigint, bigint, numeric, numeric, date, date,
  bigint, numeric, text) is
  'Pure allocation of a payment (amount 0 = posting only) against a loan state (= src/lib/loans '
  'postPayment / postInterest): interest accrued [accrued_from, to) + carry rounded half-up and '
  'posted, interest first then principal (D3), new carry (D15). Raises on overpayment and on a '
  'date before accrued_from. Internal.';

-- ---------------------------------------------------------------------------
-- Transaction-local posting marker
-- ---------------------------------------------------------------------------
create function public.loan_posting_active(p_loan_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_loan_id is not null
     and coalesce(current_setting('app.loan_posting', true), '') = p_loan_id::text;
$$;

comment on function public.loan_posting_active(uuid) is
  'True only inside loan_post_repayment() for that loan (transaction-local marker '
  'app.loan_posting). Internal.';

-- ---------------------------------------------------------------------------
-- loan_repayment_submissions (member notices; zero effect)
-- ---------------------------------------------------------------------------
create sequence public.loan_repayment_submission_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.loan_repayment_submissions (
  id uuid primary key default gen_random_uuid(),
  submission_code text not null unique
    default ('RS-' || lpad(nextval('public.loan_repayment_submission_code_seq')::text, 6, '0'))
    constraint loan_repayment_submissions_code_format check (submission_code ~ '^RS-[0-9]{6}$'),
  loan_id uuid not null references public.loans (id) on delete restrict,
  member_id uuid not null references public.members (id) on delete restrict,
  amount_centavos bigint not null
    constraint loan_repayment_submissions_amount_positive check (amount_centavos > 0)
    constraint loan_repayment_submissions_amount_cap check (amount_centavos <= 100000000000000),
  -- current_date is UTC in the database; +1 day allows "today" in Asia/Manila (UTC+8).
  paid_on date not null
    constraint loan_repayment_submissions_paid_on_not_future check (paid_on <= current_date + 1)
    constraint loan_repayment_submissions_paid_on_sane check (paid_on >= date '2000-01-01'),
  payment_method public.payment_method not null,
  reference_no text null
    constraint loan_repayment_submissions_reference_no_valid
      check (reference_no is null
             or (reference_no ~ '[^[:space:]]' and char_length(reference_no) <= 100)),
  account_hint uuid null references public.financial_accounts (id) on delete restrict,
  member_note text null
    constraint loan_repayment_submissions_member_note_valid
      check (member_note is null
             or (member_note ~ '[^[:space:]]' and char_length(member_note) <= 500)),
  -- D8: `<submitter uid>/<uuid>.<ext>` inside the private payment-receipts bucket (S15).
  receipt_path text null unique
    constraint loan_repayment_submissions_receipt_path_format check (
      receipt_path is null
      or receipt_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|pdf)$'
    ),
  status public.contribution_status not null default 'pending',
  reviewed_by uuid null references public.profiles (id) on delete restrict,
  reviewed_at timestamptz null,
  review_remarks text null
    constraint loan_repayment_submissions_review_remarks_valid
      check (review_remarks is null
             or (review_remarks ~ '[^[:space:]]' and char_length(review_remarks) <= 500)),
  repayment_id uuid null unique,
  submitted_by uuid not null references public.profiles (id) on delete restrict,
  submitted_at timestamptz not null default now(),

  constraint loan_repayment_submissions_receipt_owner check (
    receipt_path is null or split_part(receipt_path, '/', 1) = submitted_by::text
  ),
  constraint loan_repayment_submissions_status_fields check (
    case status
      when 'pending' then
        reviewed_by is null and reviewed_at is null and review_remarks is null
        and repayment_id is null
      when 'verified' then
        reviewed_by is not null and reviewed_at is not null and repayment_id is not null
      else
        reviewed_by is not null and reviewed_at is not null and review_remarks is not null
        and repayment_id is null
    end
  )
);

alter sequence public.loan_repayment_submission_code_seq
  owned by public.loan_repayment_submissions.submission_code;

create index loan_repayment_submissions_loan_idx
  on public.loan_repayment_submissions (loan_id, submitted_at);
create index loan_repayment_submissions_member_idx
  on public.loan_repayment_submissions (member_id, status);
create index loan_repayment_submissions_status_idx
  on public.loan_repayment_submissions (status, submitted_at);
create index loan_repayment_submissions_account_hint_idx
  on public.loan_repayment_submissions (account_hint);
create index loan_repayment_submissions_submitted_by_idx
  on public.loan_repayment_submissions (submitted_by);
create index loan_repayment_submissions_reviewed_by_idx
  on public.loan_repayment_submissions (reviewed_by);

comment on table public.loan_repayment_submissions is
  'Member loan repayment confirmations (spec M5). PENDING submissions have no effect: no ledger '
  'row, repayment, allocation or loan state change until an admin verifies. Never deleted; '
  'member fields immutable. Write only via submit_loan_repayment().';
comment on column public.loan_repayment_submissions.account_hint is
  'Fund location where the member says they paid (a hint, not a posting).';
comment on column public.loan_repayment_submissions.repayment_id is
  'The verified repayment posted when the submission was verified.';

-- ---------------------------------------------------------------------------
-- loan_repayments (verified repayments only)
-- ---------------------------------------------------------------------------
create sequence public.loan_repayment_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.loan_repayments (
  id uuid primary key default gen_random_uuid(),
  repayment_code text not null unique
    default ('RP-' || lpad(nextval('public.loan_repayment_code_seq')::text, 6, '0'))
    constraint loan_repayments_code_format check (repayment_code ~ '^RP-[0-9]{6}$'),
  loan_id uuid not null references public.loans (id) on delete restrict,
  member_id uuid not null references public.members (id) on delete restrict,
  paid_on date not null
    constraint loan_repayments_paid_on_sane check (paid_on >= date '2000-01-01'),
  amount_centavos bigint not null
    constraint loan_repayments_amount_positive check (amount_centavos > 0)
    constraint loan_repayments_amount_cap check (amount_centavos <= 100000000000000),
  payment_method public.payment_method not null,
  account_id uuid not null references public.financial_accounts (id) on delete restrict,
  reference_no text null
    constraint loan_repayments_reference_no_valid
      check (reference_no is null
             or (reference_no ~ '[^[:space:]]' and char_length(reference_no) <= 100)),
  -- Pending notices live in loan_repayment_submissions; a repayment row is always verified.
  status public.contribution_status not null default 'verified'
    constraint loan_repayments_verified_only check (status = 'verified'),
  verified_by uuid not null references public.profiles (id) on delete restrict,
  verified_at timestamptz not null default now(),
  remarks text null
    constraint loan_repayments_remarks_valid
      check (remarks is null or (remarks ~ '[^[:space:]]' and char_length(remarks) <= 300)),
  ledger_transaction_id uuid not null unique
    references public.financial_transactions (id) on delete restrict,
  submission_id uuid null unique
    references public.loan_repayment_submissions (id) on delete restrict,
  posting_seq integer not null
    constraint loan_repayments_posting_seq_positive check (posting_seq >= 1),
  recorded_by uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint loan_repayments_posting_seq_unique unique (loan_id, posting_seq)
);

alter sequence public.loan_repayment_code_seq owned by public.loan_repayments.repayment_code;

alter table public.loan_repayment_submissions
  add constraint loan_repayment_submissions_repayment_fk
  foreign key (repayment_id) references public.loan_repayments (id) on delete restrict;

create index loan_repayments_member_idx on public.loan_repayments (member_id, paid_on);
create index loan_repayments_account_idx on public.loan_repayments (account_id);
create index loan_repayments_verified_by_idx on public.loan_repayments (verified_by);
create index loan_repayments_recorded_by_idx on public.loan_repayments (recorded_by);

comment on table public.loan_repayments is
  'Verified loan repayments (spec M5). Each posted ONE approved loan_repayment ledger receipt '
  'and ONE allocation row, and advanced loan_state, in one transaction. Immutable; never '
  'deleted; reversal is out of scope (S23). Write only via record_loan_repayment() / '
  'verify_loan_repayment_submission().';
comment on column public.loan_repayments.posting_seq is
  'Order of the posting within the loan (1, 2, …): the allocation replay order.';

-- ---------------------------------------------------------------------------
-- repayment_allocations
-- ---------------------------------------------------------------------------
create table public.repayment_allocations (
  repayment_id uuid primary key references public.loan_repayments (id) on delete restrict,
  loan_id uuid not null references public.loans (id) on delete restrict,
  interest_posted_centavos bigint not null
    constraint repayment_allocations_interest_posted_nonnegative
      check (interest_posted_centavos >= 0),
  interest_paid_centavos bigint not null
    constraint repayment_allocations_interest_paid_nonnegative
      check (interest_paid_centavos >= 0),
  principal_paid_centavos bigint not null
    constraint repayment_allocations_principal_paid_nonnegative
      check (principal_paid_centavos >= 0),
  unpaid_interest_after bigint not null
    constraint repayment_allocations_unpaid_nonnegative check (unpaid_interest_after >= 0),
  principal_after bigint not null
    constraint repayment_allocations_principal_nonnegative check (principal_after >= 0),
  carry_num numeric not null
    constraint repayment_allocations_carry_num_integer check (carry_num = trunc(carry_num)),
  carry_den numeric not null
    constraint repayment_allocations_carry_den_positive
      check (carry_den >= 1 and carry_den = trunc(carry_den)),
  accrued_from date not null,
  accrued_to date not null,
  days integer not null,
  created_at timestamptz not null default now(),
  constraint repayment_allocations_days check (days = accrued_to - accrued_from and days >= 0),
  constraint repayment_allocations_carry_bounded check (2 * abs(carry_num) <= carry_den),
  -- D3: interest first — principal is only paid once no interest remains owed.
  constraint repayment_allocations_interest_first
    check (principal_paid_centavos = 0 or unpaid_interest_after = 0)
);

create index repayment_allocations_loan_idx on public.repayment_allocations (loan_id);

comment on table public.repayment_allocations is
  'How each verified repayment was applied (D3 interest first; D14/D15 exact accrual, half-up '
  'posting with carried residual). interest_paid_centavos = loan-interest income (D6, profit). '
  'Immutable; never deleted. Written only inside loan_post_repayment().';
comment on column public.repayment_allocations.interest_posted_centavos is
  'Interest accrued for [accrued_from, accrued_to) on the outstanding principal, plus the '
  'previous carry, rounded half-up to the centavo.';
comment on column public.repayment_allocations.carry_num is
  'Exact sub-centavo residual after posting (carry_num / carry_den centavos), |carry| <= 1/2.';

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
create function public.loan_repayment_rows_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '%.% rows cannot be changed', tg_table_schema, tg_table_name
    using errcode = '42501';
end;
$$;

-- (c) loan_repayments
create function public.loan_repayments_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
  v_next integer;
begin
  if not public.loan_posting_active(new.loan_id) then
    raise exception 'loan repayments are recorded only by record_loan_repayment() / '
      'verify_loan_repayment_submission()' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.profiles p where p.id = new.verified_by and p.role = 'admin'
  ) or not exists (
    select 1 from public.profiles p where p.id = new.recorded_by and p.role = 'admin'
  ) then
    raise exception 'only an administrator can record or verify a loan repayment'
      using errcode = '42501';
  end if;

  select l.* into v_loan from public.loans l where l.id = new.loan_id;
  if not found or v_loan.status not in ('active', 'partially_paid', 'overdue') then
    raise exception 'repayments are accepted only for active, partially paid or overdue loans'
      using errcode = '23514';
  end if;
  if new.member_id <> v_loan.member_id then
    raise exception 'loan %: a repayment belongs to the borrower', v_loan.loan_code
      using errcode = '23514';
  end if;

  select coalesce(max(r.posting_seq), 0) + 1 into v_next
    from public.loan_repayments r where r.loan_id = new.loan_id;
  if new.posting_seq <> v_next then
    raise exception 'loan %: posting_seq must be %', v_loan.loan_code, v_next
      using errcode = '23514';
  end if;

  if not exists (
    select 1 from public.financial_transactions t
     where t.id = new.ledger_transaction_id
       and t.txn_type = 'loan_repayment'
       and t.approval_status = 'approved'
       and t.direction = 'in'
       and t.category = 'none'
       and t.amount_centavos = new.amount_centavos
       and t.account_id = new.account_id
       and t.txn_date = new.paid_on
       and t.member_id = new.member_id
       and t.source_table = 'public.loan_repayments'
       and t.source_id = new.id
  ) then
    raise exception 'loan %: a repayment must be linked to its approved ledger receipt',
      v_loan.loan_code using errcode = '23514';
  end if;

  if new.submission_id is not null and not exists (
    select 1 from public.loan_repayment_submissions s
     where s.id = new.submission_id
       and s.status = 'pending'
       and s.loan_id = new.loan_id
       and s.member_id = new.member_id
       and s.amount_centavos = new.amount_centavos
  ) then
    raise exception 'a repayment can only verify a pending submission of the same loan, member '
      'and amount' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger loan_repayments_before_insert
  before insert on public.loan_repayments
  for each row execute function public.loan_repayments_before_insert();

create trigger loan_repayments_no_update
  before update on public.loan_repayments
  for each row execute function public.loan_repayment_rows_immutable();

create trigger loan_repayments_no_delete
  before delete on public.loan_repayments
  for each row execute function public.ledger_prevent_delete();

create trigger loan_repayments_no_truncate
  before truncate on public.loan_repayments
  for each statement execute function public.ledger_prevent_delete();

-- (b) repayment_allocations
create function public.repayment_allocations_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_rep public.loan_repayments%rowtype;
  v_loan public.loans%rowtype;
  v_state public.loan_state%rowtype;
  v_prev public.repayment_allocations%rowtype;
  v_c record;
begin
  if not public.loan_posting_active(new.loan_id) then
    raise exception 'repayment allocations are written only by record_loan_repayment() / '
      'verify_loan_repayment_submission()' using errcode = '42501';
  end if;

  select r.* into v_rep from public.loan_repayments r where r.id = new.repayment_id;
  if not found or v_rep.loan_id <> new.loan_id then
    raise exception 'an allocation needs a repayment of the same loan' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.loan_repayments r
     where r.loan_id = new.loan_id and r.posting_seq > v_rep.posting_seq
  ) then
    raise exception 'only the latest repayment of a loan can be allocated' using errcode = '23514';
  end if;

  select l.* into v_loan from public.loans l where l.id = new.loan_id;
  select s.* into v_state from public.loan_state s where s.loan_id = new.loan_id;
  if not found then
    raise exception 'loan %: no interest state', v_loan.loan_code using errcode = '23514';
  end if;

  -- The state must already reflect every earlier allocation (or still be the release state).
  select a.* into v_prev
    from public.repayment_allocations a
    join public.loan_repayments r on r.id = a.repayment_id
   where a.loan_id = new.loan_id
   order by r.posting_seq desc
   limit 1;
  if found then
    if v_state.principal_outstanding_centavos <> v_prev.principal_after
       or v_state.unpaid_interest_centavos <> v_prev.unpaid_interest_after
       or v_state.interest_carry_num <> v_prev.carry_num
       or v_state.interest_carry_den <> v_prev.carry_den
       or v_state.accrued_from <> v_prev.accrued_to then
      raise exception 'loan %: the interest state does not reflect the previous allocation',
        v_loan.loan_code using errcode = '23514';
    end if;
  elsif v_state.principal_outstanding_centavos <> v_loan.principal_centavos
        or v_state.unpaid_interest_centavos <> 0
        or v_state.interest_carry_num <> 0 or v_state.interest_carry_den <> 1
        or v_state.accrued_from <> v_loan.loan_date then
    raise exception 'loan %: the interest state is not the release state', v_loan.loan_code
      using errcode = '23514';
  end if;

  select * into v_c
    from public.loans_compute_payment(
      v_state.principal_outstanding_centavos, v_state.unpaid_interest_centavos,
      v_state.interest_carry_num, v_state.interest_carry_den, v_state.accrued_from,
      v_rep.paid_on, v_rep.amount_centavos, v_loan.monthly_rate_percent,
      v_loan.day_count_convention);

  if new.accrued_from <> v_state.accrued_from
     or new.accrued_to <> v_rep.paid_on
     or new.days <> v_c.days
     or new.interest_posted_centavos <> v_c.interest_posted
     or new.interest_paid_centavos <> v_c.interest_paid
     or new.principal_paid_centavos <> v_c.principal_paid
     or new.unpaid_interest_after <> v_c.unpaid_interest_after
     or new.principal_after <> v_c.principal_after
     or new.carry_num <> v_c.carry_num
     or new.carry_den <> v_c.carry_den then
    raise exception 'loan %: the allocation must equal the interest-first computation from the '
      'current state', v_loan.loan_code using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger repayment_allocations_before_insert
  before insert on public.repayment_allocations
  for each row execute function public.repayment_allocations_before_insert();

create trigger repayment_allocations_no_update
  before update on public.repayment_allocations
  for each row execute function public.loan_repayment_rows_immutable();

create trigger repayment_allocations_no_delete
  before delete on public.repayment_allocations
  for each row execute function public.ledger_prevent_delete();

create trigger repayment_allocations_no_truncate
  before truncate on public.repayment_allocations
  for each statement execute function public.ledger_prevent_delete();

-- (a) loan_state: tightened replacement of the S22 guard (the INSERT path is unchanged).
create or replace function public.loan_state_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
  v_alloc public.repayment_allocations%rowtype;
  v_amount bigint;
  v_c record;
begin
  select l.* into v_loan from public.loans l where l.id = new.loan_id;
  if tg_op = 'INSERT' then
    if not found or v_loan.status <> 'released' then
      raise exception 'loan state is created only while a loan is being released'
        using errcode = '42501';
    end if;
    if new.principal_outstanding_centavos <> v_loan.principal_centavos
       or new.unpaid_interest_centavos <> 0
       or new.interest_carry_num <> 0 or new.interest_carry_den <> 1
       or new.accrued_from <> v_loan.loan_date then
      raise exception 'loan %: the initial state must be (principal, 0, 0/1, loan date)',
        v_loan.loan_code using errcode = '23514';
    end if;
    return new;
  end if;

  if new.loan_id <> old.loan_id then
    raise exception 'loan state cannot move to another loan' using errcode = '42501';
  end if;
  -- S22 invariants first (same errors as before this slice), then provenance.
  if new.principal_outstanding_centavos < 0 or new.unpaid_interest_centavos < 0
     or new.interest_carry_den < 1 or 2 * abs(new.interest_carry_num) > new.interest_carry_den then
    raise exception 'loan %: principal and unpaid interest are non-negative and |carry| <= 1/2',
      v_loan.loan_code using errcode = '23514';
  end if;
  if new.accrued_from < old.accrued_from then
    raise exception 'loan %: interest accrual cannot move backwards', v_loan.loan_code
      using errcode = '23514';
  end if;
  if new.principal_outstanding_centavos > v_loan.principal_centavos then
    raise exception 'loan %: outstanding principal cannot exceed the released principal',
      v_loan.loan_code using errcode = '23514';
  end if;
  if not public.loan_posting_active(old.loan_id) then
    raise exception 'loan %: the interest state changes only through record_loan_repayment() / '
      'verify_loan_repayment_submission()', v_loan.loan_code using errcode = '42501';
  end if;

  -- Only to the after-values of the latest allocation, recomputed from the OLD state.
  select a.* into v_alloc
    from public.repayment_allocations a
    join public.loan_repayments r on r.id = a.repayment_id
   where a.loan_id = old.loan_id
   order by r.posting_seq desc
   limit 1;
  if not found or v_alloc.accrued_from <> old.accrued_from then
    raise exception 'loan %: the interest state can only advance by a new allocation',
      v_loan.loan_code using errcode = '23514';
  end if;
  if old.principal_outstanding_centavos = v_alloc.principal_after
     and old.unpaid_interest_centavos = v_alloc.unpaid_interest_after
     and old.interest_carry_num = v_alloc.carry_num
     and old.interest_carry_den = v_alloc.carry_den
     and old.accrued_from = v_alloc.accrued_to then
    raise exception 'loan %: this allocation has already been applied', v_loan.loan_code
      using errcode = '23514';
  end if;

  select r.amount_centavos into v_amount
    from public.loan_repayments r where r.id = v_alloc.repayment_id;
  select * into v_c
    from public.loans_compute_payment(
      old.principal_outstanding_centavos, old.unpaid_interest_centavos, old.interest_carry_num,
      old.interest_carry_den, old.accrued_from, v_alloc.accrued_to, v_amount,
      v_loan.monthly_rate_percent, v_loan.day_count_convention);

  if v_c.principal_after <> v_alloc.principal_after
     or v_c.unpaid_interest_after <> v_alloc.unpaid_interest_after
     or v_c.carry_num <> v_alloc.carry_num
     or v_c.carry_den <> v_alloc.carry_den
     or new.principal_outstanding_centavos <> v_alloc.principal_after
     or new.unpaid_interest_centavos <> v_alloc.unpaid_interest_after
     or new.interest_carry_num <> v_alloc.carry_num
     or new.interest_carry_den <> v_alloc.carry_den
     or new.accrued_from <> v_alloc.accrued_to then
    raise exception 'loan %: the interest state must equal the latest allocation''s result',
      v_loan.loan_code using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- (e) loans: paid statuses only with real repayments.
create function public.loans_repayment_status_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Every released loan has its loan_state (S22 commit-time check); loans without one never
  -- left 'approved' for real, so only the status machine (S20) applies to them.
  if not exists (select 1 from public.loan_state s where s.loan_id = new.id) then
    return new;
  end if;
  if new.status = 'fully_paid' and old.status <> 'fully_paid' then
    if not public.loan_posting_active(new.id) or not exists (
      select 1 from public.loan_state s
       where s.loan_id = new.id
         and s.principal_outstanding_centavos = 0
         and s.unpaid_interest_centavos = 0
    ) then
      raise exception 'loan % becomes fully paid only by a repayment that clears principal and '
        'interest', old.loan_code using errcode = '42501';
    end if;
  elsif new.status = 'partially_paid' and old.status <> 'partially_paid' then
    if not exists (select 1 from public.loan_repayments r where r.loan_id = new.id) then
      raise exception 'loan % has no repayment: it cannot be partially paid', old.loan_code
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger loans_repayment_status_guard
  before update on public.loans
  for each row execute function public.loans_repayment_status_guard();

-- (d) ledger: txn_type 'loan_repayment' is reserved for repayments.
create function public.financial_transactions_loan_repayment_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.reverses_transaction_id is not null and exists (
    select 1 from public.financial_transactions t
     where t.id = new.reverses_transaction_id
       and (t.txn_type = 'loan_repayment' or t.source_table = 'public.loan_repayments')
  ) then
    raise exception 'a loan repayment cannot be reversed (out of scope: its allocation and the '
      'loan''s interest state would stay applied)' using errcode = '55000';
  end if;

  if (new.txn_type = 'loan_repayment')
     <> (new.source_table is not distinct from 'public.loan_repayments') then
    raise exception 'ledger rows of type loan_repayment are posted only by record_loan_repayment() '
      '/ verify_loan_repayment_submission() (and only they may have source '
      'public.loan_repayments)' using errcode = '23514';
  end if;
  if new.txn_type <> 'loan_repayment' then
    return new;
  end if;

  if new.approval_status <> 'approved' or new.direction <> 'in' or new.category <> 'none'
     or new.member_id is null then
    raise exception 'a loan repayment is one approved inflow, category none, for the borrower'
      using errcode = '23514';
  end if;
  if coalesce(current_setting('app.loan_posting', true), '') = '' or not exists (
    select 1 from public.loans l
     where l.id::text = current_setting('app.loan_posting', true)
       and l.member_id = new.member_id
  ) then
    raise exception 'loan repayment ledger rows are posted only inside a repayment posting'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger financial_transactions_loan_repayment_guard
  before insert on public.financial_transactions
  for each row execute function public.financial_transactions_loan_repayment_guard();

-- (f) commit-time: a loan_repayment ledger row is linked back by its repayment.
create function public.financial_transactions_check_loan_repayment_link()
returns trigger
language plpgsql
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

create constraint trigger financial_transactions_loan_repayment_link
  after insert on public.financial_transactions
  deferrable initially deferred
  for each row
  when (new.txn_type = 'loan_repayment')
  execute function public.financial_transactions_check_loan_repayment_link();

-- (f) commit-time: every repayment has its allocation.
create function public.loan_repayments_check_allocated()
returns trigger
language plpgsql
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

create constraint trigger loan_repayments_allocated
  after insert on public.loan_repayments
  deferrable initially deferred
  for each row execute function public.loan_repayments_check_allocated();

-- (f) commit-time: the state reflects the latest allocation; the status matches it.
create function public.repayment_allocations_check_applied()
returns trigger
language plpgsql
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

create constraint trigger repayment_allocations_applied
  after insert on public.repayment_allocations
  deferrable initially deferred
  for each row execute function public.repayment_allocations_check_applied();

-- Submissions: pending at insert; one review transition; member fields frozen.
create function public.loan_repayment_submissions_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'pending' then
    raise exception 'a loan repayment submission is always created as pending'
      using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.loans l
     where l.id = new.loan_id and l.member_id = new.member_id
  ) or not exists (
    select 1 from public.profiles p
     where p.id = new.submitted_by and p.member_id = new.member_id
  ) then
    raise exception 'a member can only submit a repayment of their own loan'
      using errcode = '42501';
  end if;
  if new.receipt_path is not null and exists (
    select 1 from public.contribution_payment_submissions c where c.receipt_path = new.receipt_path
  ) then
    raise exception 'this receipt is already attached to another payment confirmation'
      using errcode = '23505';
  end if;
  return new;
end;
$$;

create trigger loan_repayment_submissions_before_insert
  before insert on public.loan_repayment_submissions
  for each row execute function public.loan_repayment_submissions_before_insert();

create function public.loan_repayment_submissions_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'pending' then
    raise exception 'loan repayment submission % is % and cannot be changed',
      old.submission_code, old.status using errcode = '42501';
  end if;
  if new.status = 'pending' then
    raise exception 'a pending loan repayment submission can only be verified or rejected'
      using errcode = '42501';
  end if;
  if new.id <> old.id
     or new.submission_code <> old.submission_code
     or new.loan_id <> old.loan_id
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
    raise exception 'submitted repayment details cannot be changed' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.profiles p where p.id = new.reviewed_by and p.role = 'admin'
  ) then
    raise exception 'only an administrator can review a loan repayment submission'
      using errcode = '42501';
  end if;
  if new.status = 'verified' and not exists (
    select 1 from public.loan_repayments r
     where r.id = new.repayment_id
       and r.submission_id = new.id
       and r.loan_id = new.loan_id
       and r.member_id = new.member_id
       and r.amount_centavos = new.amount_centavos
  ) then
    raise exception 'a verified submission must link the repayment posted for it'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger loan_repayment_submissions_before_update
  before update on public.loan_repayment_submissions
  for each row execute function public.loan_repayment_submissions_before_update();

create trigger loan_repayment_submissions_no_delete
  before delete on public.loan_repayment_submissions
  for each row execute function public.ledger_prevent_delete();

create trigger loan_repayment_submissions_no_truncate
  before truncate on public.loan_repayment_submissions
  for each statement execute function public.ledger_prevent_delete();

-- A receipt backs at most one confirmation across both submission tables.
create function public.payment_submissions_receipt_single_use()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.receipt_path is not null and exists (
    select 1 from public.loan_repayment_submissions s where s.receipt_path = new.receipt_path
  ) then
    raise exception 'this receipt is already attached to another payment confirmation'
      using errcode = '23505';
  end if;
  return new;
end;
$$;

create trigger payment_submissions_receipt_single_use
  before insert on public.contribution_payment_submissions
  for each row execute function public.payment_submissions_receipt_single_use();

-- ---------------------------------------------------------------------------
-- The posting (internal; called by the SECURITY DEFINER entry points)
-- ---------------------------------------------------------------------------
create function public.loan_post_repayment(
  p_actor uuid,
  p_loan_id uuid,
  p_amount_centavos bigint,
  p_paid_on date,
  p_payment_method public.payment_method,
  p_account_id uuid,
  p_reference_no text,
  p_remarks text,
  p_submission_id uuid,
  p_today date
)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_reference text := public.loan_review_clean_remarks(p_reference_no);
  v_remarks text := public.loan_review_clean_remarks(p_remarks);
  v_loan public.loans%rowtype;
  v_state public.loan_state%rowtype;
  v_member_code text;
  v_c record;
  v_repayment_id uuid := gen_random_uuid();
  v_txn_id uuid;
  v_seq integer;
begin
  if p_actor is null or not exists (
    select 1 from public.profiles p where p.id = p_actor and p.role = 'admin'
  ) then
    raise exception 'only administrators can record loan repayments' using errcode = '42501';
  end if;
  if p_loan_id is null or p_amount_centavos is null or p_paid_on is null
     or p_payment_method is null or p_account_id is null or p_today is null then
    raise exception 'loan, amount, payment date, payment method and fund location are required'
      using errcode = '22004';
  end if;

  select l.* into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found then
    raise exception 'loan not found' using errcode = '22023';
  end if;
  if v_loan.status not in ('active', 'partially_paid', 'overdue') then
    raise exception 'loan % is %: repayments are accepted only for active, partially paid or '
      'overdue loans', v_loan.loan_code, v_loan.status using errcode = '22023';
  end if;
  select s.* into v_state from public.loan_state s where s.loan_id = v_loan.id for update;
  if not found then
    raise exception 'loan % has no interest state', v_loan.loan_code using errcode = '22023';
  end if;

  if p_amount_centavos <= 0 then
    raise exception 'the amount must be greater than zero' using errcode = '22023';
  end if;
  if p_amount_centavos > 100000000000000 then
    raise exception 'amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;
  if p_paid_on > p_today then
    raise exception 'the payment date cannot be in the future' using errcode = '22023';
  end if;
  if p_paid_on < v_state.accrued_from then
    raise exception 'the payment date % is before the last posting date % (back-dating before '
      'the last posting is not allowed)', p_paid_on, v_state.accrued_from using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.financial_accounts a where a.id = p_account_id and a.is_active
  ) then
    raise exception 'choose an active fund location' using errcode = '22023';
  end if;
  if char_length(v_reference) > 100 then
    raise exception 'the reference number must be at most 100 characters' using errcode = '22023';
  end if;
  if char_length(v_remarks) > 300 then
    raise exception 'the remarks must be at most 300 characters' using errcode = '22023';
  end if;

  -- Interest-first allocation from the locked state (raises on overpayment, D3).
  select * into v_c
    from public.loans_compute_payment(
      v_state.principal_outstanding_centavos, v_state.unpaid_interest_centavos,
      v_state.interest_carry_num, v_state.interest_carry_den, v_state.accrued_from,
      p_paid_on, p_amount_centavos, v_loan.monthly_rate_percent, v_loan.day_count_convention);

  select m.member_code into v_member_code from public.members m where m.id = v_loan.member_id;
  select coalesce(max(r.posting_seq), 0) + 1 into v_seq
    from public.loan_repayments r where r.loan_id = v_loan.id;

  perform set_config('app.loan_posting', v_loan.id::text, true);

  -- 1. The receipt (one approved ledger inflow; D6 income split lives on the allocation).
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, member_id, approval_status, approved_by, approved_at,
    source_table, source_id
  ) values (
    p_paid_on, 'loan_repayment', 'in', p_amount_centavos, p_account_id, v_reference,
    left('Loan repayment ' || v_loan.loan_code || ' from ' || v_member_code
         || coalesce(': ' || v_remarks, ''), 500),
    'none', p_actor, v_loan.member_id, 'approved', p_actor, now(),
    'public.loan_repayments', v_repayment_id
  )
  returning id into v_txn_id;

  -- 2. The repayment.
  insert into public.loan_repayments (
    id, loan_id, member_id, paid_on, amount_centavos, payment_method, account_id, reference_no,
    status, verified_by, verified_at, remarks, ledger_transaction_id, submission_id,
    posting_seq, recorded_by
  ) values (
    v_repayment_id, v_loan.id, v_loan.member_id, p_paid_on, p_amount_centavos,
    p_payment_method, p_account_id, v_reference, 'verified', p_actor, now(), v_remarks,
    v_txn_id, p_submission_id, v_seq, p_actor
  );

  -- 3. The allocation.
  insert into public.repayment_allocations (
    repayment_id, loan_id, interest_posted_centavos, interest_paid_centavos,
    principal_paid_centavos, unpaid_interest_after, principal_after, carry_num, carry_den,
    accrued_from, accrued_to, days
  ) values (
    v_repayment_id, v_loan.id, v_c.interest_posted, v_c.interest_paid, v_c.principal_paid,
    v_c.unpaid_interest_after, v_c.principal_after, v_c.carry_num, v_c.carry_den,
    v_state.accrued_from, p_paid_on, v_c.days
  );

  -- 4. Advance the state (interest now accrues on the new principal from the payment date).
  update public.loan_state
     set principal_outstanding_centavos = v_c.principal_after,
         unpaid_interest_centavos = v_c.unpaid_interest_after,
         interest_carry_num = v_c.carry_num,
         interest_carry_den = v_c.carry_den,
         accrued_from = p_paid_on
   where loan_id = v_loan.id;

  -- 5. Status.
  if v_c.principal_after = 0 and v_c.unpaid_interest_after = 0 then
    update public.loans set status = 'fully_paid' where id = v_loan.id;
  elsif v_loan.status <> 'partially_paid' then
    update public.loans set status = 'partially_paid' where id = v_loan.id;
  end if;

  perform set_config('app.loan_posting', '', true);
  return v_repayment_id;
end;
$$;

comment on function public.loan_post_repayment(uuid, uuid, bigint, date, public.payment_method,
  uuid, text, text, uuid, date) is
  'Internal (no API role). The one-transaction repayment posting: ledger receipt + repayment + '
  'interest-first allocation + loan_state + status. p_today bounds the payment date (the entry '
  'points pass today in Asia/Manila).';

-- ---------------------------------------------------------------------------
-- record_loan_repayment (admins; verified immediately)
-- ---------------------------------------------------------------------------
create function public.record_loan_repayment(
  p_loan_id uuid,
  p_amount_centavos bigint,
  p_paid_on date,
  p_payment_method public.payment_method,
  p_account_id uuid,
  p_reference_no text default null,
  p_remarks text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'only administrators can record loan repayments' using errcode = '42501';
  end if;
  return public.loan_post_repayment(
    auth.uid(), p_loan_id, p_amount_centavos, p_paid_on, p_payment_method, p_account_id,
    p_reference_no, p_remarks, null, (now() at time zone 'Asia/Manila')::date
  );
end;
$$;

comment on function public.record_loan_repayment(uuid, bigint, date, public.payment_method, uuid,
  text, text) is
  'Admins only. Records a verified repayment in one transaction: approved loan_repayment ledger '
  'receipt, interest-first allocation (D3, exact accrual D14/D15), loan_state advanced, status '
  'partially_paid / fully_paid. Date between the last posting date and today (Asia/Manila). '
  'Overpayment rejected. Returns the repayment id.';

-- ---------------------------------------------------------------------------
-- submit_loan_repayment (members; pending, zero effect)
-- ---------------------------------------------------------------------------
create function public.submit_loan_repayment(
  p_loan_id uuid,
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
  v_loan public.loans%rowtype;
  v_reference text := public.loan_review_clean_remarks(p_reference_no);
  v_note text := public.loan_review_clean_remarks(p_member_note);
  v_receipt text := public.loan_review_clean_remarks(p_receipt_path);
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'sign in to submit a repayment confirmation' using errcode = '42501';
  end if;
  select m.* into v_member
    from public.profiles p
    join public.members m on m.id = p.member_id
   where p.id = v_uid;
  if not found then
    raise exception 'only members can submit repayment confirmations' using errcode = '42501';
  end if;
  if v_member.status <> 'active' then
    raise exception 'member % is %: only active members can submit payment confirmations',
      v_member.member_code, v_member.status using errcode = '42501';
  end if;

  if p_loan_id is null or p_amount_centavos is null or p_paid_on is null
     or p_payment_method is null then
    raise exception 'loan, amount, payment date and payment method are required'
      using errcode = '22004';
  end if;
  select l.* into v_loan from public.loans l where l.id = p_loan_id;
  -- Another member's loan is reported exactly like a missing one (no existence oracle).
  if not found or v_loan.member_id <> v_member.id then
    raise exception 'loan not found' using errcode = '22023';
  end if;
  if v_loan.status not in ('active', 'partially_paid', 'overdue') then
    raise exception 'loan % is %: repayments are accepted only for active, partially paid or '
      'overdue loans', v_loan.loan_code, v_loan.status using errcode = '22023';
  end if;
  if p_amount_centavos <= 0 then
    raise exception 'the amount must be greater than zero' using errcode = '22023';
  end if;
  if p_amount_centavos > 100000000000000 then
    raise exception 'amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;
  if p_paid_on > (now() at time zone 'Asia/Manila')::date then
    raise exception 'the payment date cannot be in the future' using errcode = '22023';
  end if;
  if p_paid_on < v_loan.loan_date then
    raise exception 'the payment date cannot be before the loan date' using errcode = '22023';
  end if;
  if char_length(v_reference) > 100 then
    raise exception 'the reference number must be at most 100 characters' using errcode = '22023';
  end if;
  if char_length(v_note) > 500 then
    raise exception 'the note must be at most 500 characters' using errcode = '22023';
  end if;
  if p_account_hint is not null and not exists (
    select 1 from public.financial_accounts a where a.id = p_account_hint and a.is_active
  ) then
    raise exception 'fund location not found or inactive' using errcode = '22023';
  end if;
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

  insert into public.loan_repayment_submissions (
    loan_id, member_id, amount_centavos, paid_on, payment_method, reference_no, account_hint,
    member_note, receipt_path, status, submitted_by
  ) values (
    v_loan.id, v_member.id, p_amount_centavos, p_paid_on, p_payment_method, v_reference,
    p_account_hint, v_note, v_receipt, 'pending', v_uid
  )
  returning id into v_id;
  return v_id;
end;
$$;

comment on function public.submit_loan_repayment(uuid, bigint, date, public.payment_method, text,
  uuid, text, text) is
  'Active members only, own active / partially paid / overdue loan. Records a PENDING repayment '
  'confirmation: no ledger row, repayment, allocation or state change until an admin verifies.';

-- ---------------------------------------------------------------------------
-- verify / reject (admins)
-- ---------------------------------------------------------------------------
create function public.verify_loan_repayment_submission(
  p_submission_id uuid,
  p_account_id uuid default null,
  p_paid_on date default null,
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
  v_sub public.loan_repayment_submissions%rowtype;
  v_remarks text := public.payment_review_remarks(p_remarks);
  v_account uuid;
  v_repayment_id uuid;
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'only administrators can verify repayment confirmations'
      using errcode = '42501';
  end if;
  if p_submission_id is null then
    raise exception 'repayment confirmation is required' using errcode = '22004';
  end if;
  if v_remarks is not null and char_length(v_remarks) > 300 then
    raise exception 'the remarks must be at most 300 characters' using errcode = '22023';
  end if;

  select s.* into v_sub
    from public.loan_repayment_submissions s
   where s.id = p_submission_id
     for update;
  if not found then
    raise exception 'repayment confirmation not found' using errcode = '22023';
  end if;
  if v_sub.status <> 'pending' then
    raise exception 'repayment confirmation % is already %', v_sub.submission_code, v_sub.status
      using errcode = '55000';
  end if;

  v_account := coalesce(p_account_id, v_sub.account_hint);
  if v_account is null then
    raise exception 'choose the fund location that received the payment' using errcode = '22004';
  end if;

  -- Loan, member, amount, method and reference come from the submission.
  v_repayment_id := public.loan_post_repayment(
    v_uid, v_sub.loan_id, v_sub.amount_centavos, coalesce(p_paid_on, v_sub.paid_on),
    v_sub.payment_method, v_account, v_sub.reference_no,
    coalesce(v_remarks, 'repayment confirmation ' || v_sub.submission_code),
    v_sub.id, (now() at time zone 'Asia/Manila')::date
  );

  update public.loan_repayment_submissions
     set status = 'verified',
         reviewed_by = v_uid,
         reviewed_at = now(),
         review_remarks = v_remarks,
         repayment_id = v_repayment_id
   where id = v_sub.id;

  return v_repayment_id;
end;
$$;

comment on function public.verify_loan_repayment_submission(uuid, uuid, date, text) is
  'Admins only. Posts a PENDING repayment confirmation exactly like record_loan_repayment() '
  '(amount from the submission; fund location defaults to the member''s hint, date to paid_on) '
  'and marks it verified, once. Returns the repayment id.';

create function public.reject_loan_repayment_submission(p_submission_id uuid, p_remarks text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.loan_repayment_submissions%rowtype;
  v_remarks text := public.payment_review_remarks(p_remarks);
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'only administrators can reject repayment confirmations'
      using errcode = '42501';
  end if;
  if p_submission_id is null then
    raise exception 'repayment confirmation is required' using errcode = '22004';
  end if;
  if v_remarks is null then
    raise exception 'remarks are required to reject a repayment confirmation'
      using errcode = '22004';
  end if;
  if char_length(v_remarks) > 500 then
    raise exception 'remarks must be at most 500 characters' using errcode = '22023';
  end if;

  select s.* into v_sub
    from public.loan_repayment_submissions s
   where s.id = p_submission_id
     for update;
  if not found then
    raise exception 'repayment confirmation not found' using errcode = '22023';
  end if;
  if v_sub.status <> 'pending' then
    raise exception 'repayment confirmation % is already %', v_sub.submission_code, v_sub.status
      using errcode = '55000';
  end if;

  update public.loan_repayment_submissions
     set status = 'rejected',
         reviewed_by = auth.uid(),
         reviewed_at = now(),
         review_remarks = v_remarks
   where id = v_sub.id;
end;
$$;

comment on function public.reject_loan_repayment_submission(uuid, text) is
  'Admins only. Rejects a PENDING repayment confirmation with required remarks, once. No '
  'financial effect.';

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.loan_repayment_submissions enable row level security;
alter table public.loan_repayments enable row level security;
alter table public.repayment_allocations enable row level security;

create policy loan_repayment_submissions_admin_select on public.loan_repayment_submissions
  for select to authenticated
  using ((select public.is_admin()));

create policy loan_repayment_submissions_select_own on public.loan_repayment_submissions
  for select to authenticated
  using (member_id = (select public.current_member_id()));

create policy loan_repayments_admin_select on public.loan_repayments
  for select to authenticated
  using ((select public.is_admin()));

create policy loan_repayments_select_own on public.loan_repayments
  for select to authenticated
  using (member_id = (select public.current_member_id()));

create policy repayment_allocations_admin_select on public.repayment_allocations
  for select to authenticated
  using ((select public.is_admin()));

create policy repayment_allocations_select_own on public.repayment_allocations
  for select to authenticated
  using (exists (
    select 1 from public.loans l
     where l.id = repayment_allocations.loan_id
       and l.member_id = (select public.current_member_id())
  ));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on table public.loan_repayment_submissions, public.loan_repayments,
  public.repayment_allocations from public, anon, authenticated, service_role;
revoke all on sequence public.loan_repayment_submission_code_seq, public.loan_repayment_code_seq
  from public, anon, authenticated, service_role;
grant select on table public.loan_repayment_submissions, public.loan_repayments,
  public.repayment_allocations to authenticated;

revoke execute on function public.record_loan_repayment(uuid, bigint, date,
  public.payment_method, uuid, text, text) from public, anon, service_role;
grant execute on function public.record_loan_repayment(uuid, bigint, date,
  public.payment_method, uuid, text, text) to authenticated;
revoke execute on function public.submit_loan_repayment(uuid, bigint, date,
  public.payment_method, text, uuid, text, text) from public, anon, service_role;
grant execute on function public.submit_loan_repayment(uuid, bigint, date,
  public.payment_method, text, uuid, text, text) to authenticated;
revoke execute on function public.verify_loan_repayment_submission(uuid, uuid, date, text)
  from public, anon, service_role;
grant execute on function public.verify_loan_repayment_submission(uuid, uuid, date, text)
  to authenticated;
revoke execute on function public.reject_loan_repayment_submission(uuid, text)
  from public, anon, service_role;
grant execute on function public.reject_loan_repayment_submission(uuid, text) to authenticated;

-- Internal: no API role may execute these.
revoke execute on function public.round_half_up(numeric, numeric)
  from public, anon, authenticated, service_role;
revoke execute on function public.loans_accrue_exact(bigint, numeric, date, date, text)
  from public, anon, authenticated, service_role;
revoke execute on function public.loans_compute_payment(bigint, bigint, numeric, numeric, date,
  date, bigint, numeric, text) from public, anon, authenticated, service_role;
revoke execute on function public.loan_posting_active(uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_post_repayment(uuid, uuid, bigint, date,
  public.payment_method, uuid, text, text, uuid, date)
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_repayment_rows_immutable()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_repayments_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.repayment_allocations_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.loans_repayment_status_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_loan_repayment_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_check_loan_repayment_link()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_repayments_check_allocated()
  from public, anon, authenticated, service_role;
revoke execute on function public.repayment_allocations_check_applied()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_repayment_submissions_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_repayment_submissions_before_update()
  from public, anon, authenticated, service_role;
revoke execute on function public.payment_submissions_receipt_single_use()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_state_guard()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
select audit.attach('public.loan_repayment_submissions');
select audit.attach('public.loan_repayments');
select audit.attach('public.repayment_allocations');
