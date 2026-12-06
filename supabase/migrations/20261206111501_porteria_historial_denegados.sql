-- Un rechazo es un intento auditable. Solo un ingreso efectivo exige una ficha operativa.
drop trigger if exists trg_reject_inactive_access on public.access_logs;
create trigger trg_reject_inactive_access
  before insert on public.access_logs
  for each row when (new.status is distinct from 'denied')
  execute function public.reject_nonoperational_member_write();

create index if not exists access_logs_denied_day_time_idx
  on public.access_logs (logged_on, logged_at desc, id) where status = 'denied';
