-- Local development seed data. Applied by `npm run db:reset` after migrations.
-- FAKE DATA ONLY: never put real member names, contact details or balances here.
-- Later slices add rows as their tables are created.

-- ---------------------------------------------------------------------------
-- S04 · auth users (LOCAL ONLY). Every account's password is `password123`.
-- profiles rows are created automatically by the on_auth_user_created trigger.
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
values
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000a001',
   'authenticated', 'authenticated', 'admin@example.test',
   extensions.crypt('password123', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000b001',
   'authenticated', 'authenticated', 'member.one@example.test',
   extensions.crypt('password123', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000b002',
   'authenticated', 'authenticated', 'member.two@example.test',
   extensions.crypt('password123', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');

insert into auth.identities (
  id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
)
select gen_random_uuid(), u.id, u.id::text, 'email',
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
       now(), now(), now()
from auth.users u
where u.email in ('admin@example.test', 'member.one@example.test', 'member.two@example.test');

-- ---------------------------------------------------------------------------
-- S04 · members (obviously fake people) and profile links
-- ---------------------------------------------------------------------------
insert into public.members (id, full_name, contact_number, email, date_joined)
values
  ('00000000-0000-4000-8000-0000000c0001', 'Test Member One', '+00 000 000 0001',
   'member.one@example.test', '2026-01-05'),
  ('00000000-0000-4000-8000-0000000c0002', 'Test Member Two', '+00 000 000 0002',
   'member.two@example.test', '2026-02-10');

-- S12 · admin-only notes live in member_notes (members cannot read them).
insert into public.member_notes (member_id, notes)
values
  ('00000000-0000-4000-8000-0000000c0001', 'Seed data (fake).'),
  ('00000000-0000-4000-8000-0000000c0002', 'Seed data (fake).');

update public.profiles set role = 'admin'
where id = '00000000-0000-4000-8000-00000000a001';

update public.profiles set member_id = '00000000-0000-4000-8000-0000000c0001'
where id = '00000000-0000-4000-8000-00000000b001';

update public.profiles set member_id = '00000000-0000-4000-8000-0000000c0002'
where id = '00000000-0000-4000-8000-00000000b002';
