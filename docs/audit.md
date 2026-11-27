# Audit log

Introduced in S05 (`supabase/migrations/*_audit_log.sql`). Spec §6 "Audit logging", §8 table 14.

## What is recorded

`public.audit_logs` gets one row per INSERT, UPDATE or DELETE on every audited table:

| column           | meaning                                                                      |
| ---------------- | ---------------------------------------------------------------------------- |
| `occurred_at`    | `now()` of the writing transaction                                           |
| `actor_id`       | `auth.uid()` of the caller; `null` for migrations, seeds, system jobs        |
| `actor_role`     | `admin` / `member` from `profiles`, else the JWT `role` claim, else the DB session user |
| `action`         | `INSERT`, `UPDATE` or `DELETE`                                               |
| `table_name`     | schema-qualified, e.g. `public.members`                                      |
| `record_id`      | primary key as text (composite keys joined with `,`)                         |
| `old_data`       | full row before (UPDATE/DELETE)                                              |
| `new_data`       | full row after (INSERT/UPDATE)                                               |
| `changed_fields` | UPDATE only: columns whose value changed                                     |

No-op updates (nothing changed except `updated_at`) are not logged. A statement that fails or
is rolled back leaves no audit row, because the audit row is written in the same transaction.

## Guarantees

- Append-only: no API role (`anon`, `authenticated`, `service_role`) has INSERT/UPDATE/DELETE/TRUNCATE
  on `audit_logs`; BEFORE UPDATE/DELETE/TRUNCATE triggers raise even for the table owner.
- Only admins can read it (RLS). Members and anon see nothing.
- Rows are written only by `audit.log_change()` (SECURITY DEFINER, `search_path = ''`).
- The `audit` schema is not exposed through the API and its functions are not executable by API roles.

## Rule for every new business table

**Every migration that creates a business table must attach the audit trigger in the same migration:**

```sql
create table public.<table> ( id uuid primary key default gen_random_uuid(), ... );
alter table public.<table> enable row level security;
-- policies / grants ...
select audit.attach('public.<table>');
```

`audit.attach(regclass)`:

- requires the table to have a primary key (used for `record_id`);
- is idempotent (drops and recreates the `audit_log_change` trigger);
- refuses `public.audit_logs` itself.

pgTAP for the new table should assert `has_trigger('public', '<table>', 'audit_log_change')`.

Do not store secrets (passwords, tokens) in audited tables: whole rows are copied into `old_data` / `new_data`.

## Members are never hard-deleted

Since S05, no API role may DELETE from `public.members` (privilege revoked, no DELETE policy).
Deactivate a member with `status = 'inactive'`; the change is audited.
