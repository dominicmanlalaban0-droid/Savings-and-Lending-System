-- Smoke test: proves the local stack and the pgTAP harness work (`npm run test:db`).
begin;

select plan(3);

select has_extension('pgtap', 'pgtap extension is installed');
select has_schema('public', 'public schema exists');
select ok(current_setting('server_version_num')::int >= 150000, 'PostgreSQL 15 or newer');

select * from finish();

rollback;
