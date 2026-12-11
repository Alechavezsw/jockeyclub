begin;
do $lab_bootstrap$
begin
 if (select count(*) from public.members) <> 16
    or exists(select 1 from public.members where member_number not like '9999%' or full_name not like 'PR172 synthetic%')
    or exists(select 1 from public.profiles where full_name not like 'PR172 synthetic%')
    or exists(select 1 from cron.job)
    or exists(select 1 from vault.secrets) then
  raise exception 'Lab bootstrap refused: existing synthetic-only and isolation checks failed';
 end if;
end
$lab_bootstrap$;
create table app_private.connect_lab_environment (
 singleton boolean primary key default true check (singleton),
 project_ref text not null check (project_ref = 'rkvjhezmkluimwoazpzo'),
 source_main_sha text not null,
 schema_checked_at timestamptz,
 sync_status text not null default 'updating',
 mode text not null default 'sql_ui_synthetic_external_calls_blocked',
 created_at timestamptz not null default now()
);
alter table app_private.connect_lab_environment enable row level security;
revoke all on app_private.connect_lab_environment from public,anon,authenticated;
insert into app_private.connect_lab_environment (project_ref,source_main_sha)
values ('rkvjhezmkluimwoazpzo','fc693f490bbfa049569e66d6e96a0fd8a0071746');
comment on table app_private.connect_lab_environment is 'Connect isolated lab marker. Never restore or merge this branch into production.';
commit;
