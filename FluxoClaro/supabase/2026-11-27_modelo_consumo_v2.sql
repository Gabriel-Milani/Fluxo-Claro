-- FluxoClaro v2 — migração incremental. Executar UMA VEZ, após backup.
-- Pré-requisito: migração dos PDFs já instalada. Não executar schema.sql novamente.
-- Toda a transformação é transacional; qualquer erro desfaz este arquivo inteiro.
begin;

do $$ begin
  if to_regclass('public.consumption_points') is not null then
    raise exception 'Modelo v2 já existe. Não reaplique a migração.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='readings' and column_name='attachment_path') then
    raise exception 'Instale primeiro a migração de PDFs.';
  end if;
end $$;

create temporary table fc_v2_before on commit drop as
select id,organization_id,location_id,resource,period_date,consumption,cost_brl,notes,
  created_by,created_at,updated_at,attachment_path,attachment_name from public.readings;

alter table public.organizations
  add column kind text not null default 'outro' check (kind in ('condominio','comercio','escritorio','escola','outro')),
  add column metering_mode text not null default 'not_informed' check (metering_mode in ('collective','individual','mixed','not_informed')),
  add constraint org_condominium_mode check (kind='condominio' or metering_mode='not_informed');
alter table public.locations
  add column location_type text not null default 'site' check (location_type in ('site','building','block','apartment','common','other')),
  add column active boolean not null default true;

create table public.consumption_points (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  location_id uuid not null,
  name text not null check (char_length(trim(name)) between 2 and 100),
  resource text not null check (resource in ('water','energy')),
  measurement_mode text not null default 'bill' check (measurement_mode in ('meter','shared','bill')),
  scope text not null default 'independent' check (scope in ('total','individual','common','independent')),
  parent_point_id uuid,
  active boolean not null default true,
  is_legacy boolean not null default false,
  utility_name text not null default '' check (char_length(utility_name)<=120),
  installation_id text not null default '' check (char_length(installation_id)<=100),
  created_at timestamptz not null default now(),
  unique(id,organization_id),
  unique(id,organization_id,resource),
  unique(id,organization_id,location_id,resource),
  foreign key (location_id,organization_id) references public.locations(id,organization_id),
  foreign key (parent_point_id,organization_id,resource) references public.consumption_points(id,organization_id,resource),
  check (parent_point_id is null or (parent_point_id<>id and scope in ('individual','common')))
);
create index points_org on public.consumption_points(organization_id);
create index points_parent on public.consumption_points(parent_point_id);
create unique index points_legacy_location on public.consumption_points(location_id,resource) where is_legacy;

create table public.meters (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  point_id uuid not null,
  identifier text not null check (char_length(trim(identifier)) between 1 and 100),
  installed_on date not null,
  retired_on date,
  created_at timestamptz not null default now(),
  unique(id,organization_id,point_id),
  foreign key (point_id,organization_id) references public.consumption_points(id,organization_id),
  check (retired_on is null or retired_on>=installed_on)
);
create index meters_point on public.meters(point_id);

alter table public.readings
  add column point_id uuid,
  add column meter_id uuid,
  add column period_start date,
  add column period_end date,
  add column source text not null default 'manual' check (source in ('manual','invoice','other')),
  add column has_invoice boolean not null default false,
  add column coverage_confirmed boolean not null default false,
  add column coverage_point_ids uuid[] not null default '{}',
  add constraint reading_dates check ((period_start is null and period_end is null) or
    (period_start is not null and period_end is not null and period_end>=period_start and period_end-period_start<=366)),
  add constraint reading_meter_dates check (meter_id is null or period_start is not null);

-- Não inventar equipamentos, datas de leitura ou abrangência para registros antigos.
insert into public.consumption_points(organization_id,location_id,name,resource,is_legacy)
select distinct organization_id,location_id,
  case resource when 'water' then 'Água — histórico' else 'Energia — histórico' end,resource,true
from public.readings;
alter table public.readings disable trigger fluxoclaro_touch_reading;
update public.readings r set point_id=p.id,
  has_invoice=(r.cost_brl is not null or r.attachment_path is not null)
from public.consumption_points p
where p.is_legacy and p.location_id=r.location_id and p.resource=r.resource;
alter table public.readings enable trigger fluxoclaro_touch_reading;
alter table public.readings alter column point_id set not null;
-- Retira apenas a restrição antiga de unicidade, preservando todas as linhas.
alter table public.readings drop constraint readings_location_id_resource_period_date_key;
alter table public.readings
  add constraint reading_point_month unique(point_id,period_date),
  add constraint reading_point_tenant foreign key(point_id,organization_id,location_id,resource)
    references public.consumption_points(id,organization_id,location_id,resource),
  add constraint reading_meter_point foreign key(meter_id,organization_id,point_id)
    references public.meters(id,organization_id,point_id),
  add constraint reading_id_org unique(id,organization_id);
create index readings_point_dates on public.readings(point_id,period_start,period_end);

-- Fatura é entidade separada. Seu ID coincide com a leitura associada neste MVP (1:1).
-- Os campos antigos permanecem como espelho de compatibilidade, sincronizados pelo banco.
create table public.invoices (
  id uuid primary key,
  organization_id uuid not null,
  reading_id uuid not null unique,
  reference_date date not null,
  utility_name text not null default '' check (char_length(utility_name)<=120),
  installation_id text not null default '' check (char_length(installation_id)<=100),
  cost_brl numeric(12,2),
  attachment_path text,
  attachment_name text,
  created_at timestamptz not null default now(),
  foreign key(reading_id,organization_id) references public.readings(id,organization_id) on delete cascade,
  check(id=reading_id)
);
insert into public.invoices(id,organization_id,reading_id,reference_date,cost_brl,attachment_path,attachment_name)
select id,organization_id,id,period_date,cost_brl,attachment_path,attachment_name from public.readings where has_invoice;

-- Fila transacional para limpeza do Storage. Nunca exclui objetos ainda vinculados.
create table public.pdf_cleanup_queue (
  organization_id uuid not null references public.organizations(id),
  path text primary key,
  created_at timestamptz not null default now(),
  check(split_part(path,'/',1)=organization_id::text)
);

create function public.fc_validate_point() returns trigger
language plpgsql set search_path='' as $$
declare parent public.consumption_points;
begin
  if tg_op='UPDATE' and (new.organization_id,new.location_id,new.resource,new.parent_point_id,new.scope,new.is_legacy)
    is distinct from (old.organization_id,old.location_id,old.resource,old.parent_point_id,old.scope,old.is_legacy) then
    if exists(select 1 from public.readings where point_id=old.id or old.id=any(coverage_point_ids)) or exists(select 1 from public.consumption_points where parent_point_id=old.id) then
      raise exception 'Ponto com histórico ou subpontos: preserve a estrutura; arquive e crie outro ponto.';
    end if;
  end if;
  if new.parent_point_id is not null then
    select * into parent from public.consumption_points where id=new.parent_point_id for update;
    if not found or parent.scope<>'total' or parent.parent_point_id is not null or not parent.active then
      raise exception 'Selecione um ponto geral ativo do mesmo recurso e organização.';
    end if;
  end if;
  return new;
end $$;
create trigger fc_validate_point before insert or update on public.consumption_points
for each row execute function public.fc_validate_point();

create function public.fc_validate_meter() returns trigger
language plpgsql set search_path='' as $$
begin
  perform 1 from public.consumption_points where id=new.point_id and organization_id=new.organization_id for update;
  if tg_op='UPDATE' then
    if (new.point_id,new.organization_id,new.installed_on) is distinct from (old.point_id,old.organization_id,old.installed_on) then
      raise exception 'Não altere o vínculo ou a instalação de um medidor; cadastre o substituto.';
    end if;
    if exists(select 1 from public.readings where meter_id=new.id and (period_start<new.installed_on or period_end>coalesce(new.retired_on,'infinity'::date))) then
      raise exception 'A retirada não pode invalidar leituras já registradas.';
    end if;
  end if;
  if exists(select 1 from public.meters m where m.point_id=new.point_id and m.id<>new.id
    and daterange(m.installed_on,m.retired_on,'[]') && daterange(new.installed_on,new.retired_on,'[]')) then
    raise exception 'Datas sobrepostas com outro medidor deste ponto. Retire o anterior antes de instalar o substituto.';
  end if;
  return new;
end $$;
create trigger fc_validate_meter before insert or update on public.meters
for each row execute function public.fc_validate_meter();

create function public.fc_validate_reading() returns trigger
language plpgsql set search_path='' as $$
declare p public.consumption_points; m public.meters;
begin
  -- Compatibilidade com a versão anterior durante o deploy.
  if new.point_id is null then
    insert into public.consumption_points(organization_id,location_id,name,resource,is_legacy)
    values(new.organization_id,new.location_id,case new.resource when 'water' then 'Água — histórico' else 'Energia — histórico' end,new.resource,true)
    on conflict(location_id,resource) where is_legacy do nothing;
    select id into new.point_id from public.consumption_points where location_id=new.location_id and resource=new.resource and is_legacy;
  end if;
  select * into p from public.consumption_points where id=new.point_id and organization_id=new.organization_id for update;
  if not found then raise exception 'Ponto de consumo não pertence à organização.'; end if;
  if tg_op='UPDATE' and new.point_id<>old.point_id then raise exception 'Não transfira uma leitura entre pontos; corrija o registro no ponto original.'; end if;
  if not p.active and (tg_op='INSERT') then raise exception 'Ponto arquivado não aceita novos lançamentos.'; end if;
  if not exists(select 1 from public.locations where id=p.location_id and active) and tg_op='INSERT' then raise exception 'Local arquivado não aceita novos lançamentos.'; end if;
  if (new.location_id,new.resource) is distinct from (p.location_id,p.resource) then raise exception 'Local ou recurso incompatível com o ponto.'; end if;
  if new.period_start is not null and exists(select 1 from public.readings r where r.point_id=new.point_id and r.id<>new.id and
    daterange(r.period_start,r.period_end,'[]') && daterange(new.period_start,new.period_end,'[]') and r.period_start is not null) then
    raise exception 'O período se sobrepõe a outro lançamento deste ponto.';
  end if;
  if new.meter_id is not null then
    select * into m from public.meters where id=new.meter_id and organization_id=new.organization_id and point_id=new.point_id;
    if not found or new.period_start<m.installed_on or new.period_end>coalesce(m.retired_on,'infinity'::date) then
      raise exception 'Medidor incompatível ou período fora da instalação/retirada.';
    end if;
  end if;
  if new.source='invoice' and not new.has_invoice and new.cost_brl is null and new.attachment_path is null then raise exception 'Origem fatura exige uma fatura vinculada.'; end if;
  new.has_invoice=new.has_invoice or new.cost_brl is not null or new.attachment_path is not null;
  if new.coverage_confirmed then
    if p.scope<>'total' or new.period_start is null then raise exception 'Cobertura completa exige ponto geral e datas informadas.'; end if;
    -- Congela os IDs esperados naquele período; mudanças futuras não reescrevem o histórico.
    if tg_op='INSERT' then
      select coalesce(array_agg(id order by id),'{}') into new.coverage_point_ids from public.consumption_points where parent_point_id=p.id and scope='individual' and active;
    elsif not old.coverage_confirmed then
      select coalesce(array_agg(id order by id),'{}') into new.coverage_point_ids from public.consumption_points where parent_point_id=p.id and scope='individual' and active;
    else new.coverage_point_ids=old.coverage_point_ids;
    end if;
    if cardinality(new.coverage_point_ids)=0 then raise exception 'Cadastre os pontos individuais antes de confirmar a cobertura.'; end if;
  else new.coverage_point_ids='{}';
  end if;
  return new;
end $$;
create trigger fc_validate_reading before insert or update on public.readings
for each row execute function public.fc_validate_reading();

create function public.fc_sync_invoice() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op in ('UPDATE','DELETE') then
    if old.attachment_path is not null and (tg_op='DELETE' or old.attachment_path is distinct from new.attachment_path) then
      insert into public.pdf_cleanup_queue(organization_id,path) values(old.organization_id,old.attachment_path) on conflict do nothing;
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  if new.has_invoice then
    insert into public.invoices(id,organization_id,reading_id,reference_date,cost_brl,attachment_path,attachment_name)
    values(new.id,new.organization_id,new.id,new.period_date,new.cost_brl,new.attachment_path,new.attachment_name)
    on conflict(id) do update set reference_date=excluded.reference_date,cost_brl=excluded.cost_brl,
      attachment_path=excluded.attachment_path,attachment_name=excluded.attachment_name;
  else delete from public.invoices where reading_id=new.id;
  end if;
  return new;
end $$;
create trigger fc_sync_invoice after insert or update or delete on public.readings
for each row execute function public.fc_sync_invoice();

-- A mesma instalação identificada não pode ser faturada duas vezes no mesmo mês
-- ou em janelas de leitura sobrepostas, mesmo quando cadastrada em pontos distintos.
create function public.fc_validate_invoice() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.organizations where id=new.organization_id for update;
  if trim(new.utility_name)<>'' and trim(new.installation_id)<>'' and exists(
    select 1 from public.invoices i
    join public.readings r on r.id=i.reading_id
    join public.readings current_reading on current_reading.id=new.reading_id
    where i.id<>new.id and i.organization_id=new.organization_id and r.resource=current_reading.resource
      and lower(trim(i.utility_name))=lower(trim(new.utility_name))
      and lower(trim(i.installation_id))=lower(trim(new.installation_id))
      and (i.reference_date=new.reference_date or
        (r.period_start is not null and current_reading.period_start is not null and
         daterange(r.period_start,r.period_end,'[]') && daterange(current_reading.period_start,current_reading.period_end,'[]')))
  ) then raise exception 'Já existe fatura desta instalação e concessionária no período. Confira se os pontos representam a mesma conta.'; end if;
  return new;
end $$;
create trigger fc_validate_invoice before insert or update on public.invoices
for each row execute function public.fc_validate_invoice();

-- Transação única para leitura + metadados da fatura. RLS continua ativa (invoker).
create function public.fc_save_measurement(payload jsonb) returns uuid
language plpgsql security invoker set search_path='' as $$
declare rid uuid=(payload->>'id')::uuid; org uuid=(payload->>'organization_id')::uuid; saved uuid;
begin
  if auth.uid() is null then raise exception 'Autenticação necessária'; end if;
  if payload->>'operation'='update' then
    update public.readings set period_date=(payload->>'period_date')::date,
      consumption=(payload->>'consumption')::numeric,cost_brl=(payload->>'cost_brl')::numeric,
      notes=coalesce(payload->>'notes',''),meter_id=(payload->>'meter_id')::uuid,
      period_start=(payload->>'period_start')::date,period_end=(payload->>'period_end')::date,
      source=payload->>'source',has_invoice=(payload->>'has_invoice')::boolean,
      coverage_confirmed=coalesce((payload->>'coverage_confirmed')::boolean,false),
      attachment_path=payload->>'attachment_path',attachment_name=payload->>'attachment_name'
    where id=rid and organization_id=org and point_id=(payload->>'point_id')::uuid returning id into saved;
    if saved is null then raise exception 'Lançamento não encontrado ou acesso negado'; end if;
  elsif payload->>'operation'='insert' then
    insert into public.readings(id,organization_id,location_id,point_id,resource,period_date,consumption,cost_brl,notes,meter_id,period_start,period_end,source,has_invoice,coverage_confirmed,attachment_path,attachment_name,created_by)
    values(rid,org,(payload->>'location_id')::uuid,(payload->>'point_id')::uuid,payload->>'resource',(payload->>'period_date')::date,
      (payload->>'consumption')::numeric,(payload->>'cost_brl')::numeric,coalesce(payload->>'notes',''),(payload->>'meter_id')::uuid,
      (payload->>'period_start')::date,(payload->>'period_end')::date,payload->>'source',(payload->>'has_invoice')::boolean,
      coalesce((payload->>'coverage_confirmed')::boolean,false),payload->>'attachment_path',payload->>'attachment_name',auth.uid()) returning id into saved;
  else raise exception 'Operação inválida'; end if;
  update public.invoices set utility_name=coalesce(payload->>'utility_name',''),installation_id=coalesce(payload->>'installation_id','')
    where reading_id=saved and organization_id=org;
  return saved;
end $$;

-- Reserva antes do upload: falhas/fechamento do navegador deixam item recuperável na fila.
create function public.fc_reserve_pdf(org_id uuid, reading_id uuid, object_id uuid) returns text
language plpgsql security invoker set search_path='' as $$
declare path text=org_id::text||'/'||reading_id::text||'/'||object_id::text||'.pdf';
begin
  insert into public.pdf_cleanup_queue(organization_id,path) values(org_id,path);
  return path;
end $$;

-- Fila só expõe itens não vinculados. A limpeza remove somente arquivos de mais de 1 hora.
create function public.fc_pending_pdf_cleanup(org_id uuid) returns setof public.pdf_cleanup_queue
language sql security invoker set search_path='' as $$
  select q.* from public.pdf_cleanup_queue q
  where q.organization_id=org_id and q.created_at<now()-interval '1 hour'
    and not exists(select 1 from public.readings r where r.attachment_path=q.path);
$$;

-- RLS das novas entidades usa a associação já existente, sem ampliar permissões.
do $$ declare tab text; begin
  foreach tab in array array['consumption_points','meters','invoices','pdf_cleanup_queue'] loop
    execute format('alter table public.%I enable row level security',tab);
    execute format('revoke all on public.%I from anon, authenticated',tab);
    execute format('create policy v2_read_member on public.%I for select to authenticated using (exists(select 1 from public.organization_members m where m.organization_id=%I.organization_id and m.user_id=(select auth.uid())))',tab,tab);
    if tab<>'invoices' then
      execute format('create policy v2_insert_editor on public.%I for insert to authenticated with check (exists(select 1 from public.organization_members m where m.organization_id=%I.organization_id and m.user_id=(select auth.uid()) and m.role in (''owner'',''admin'')))',tab,tab);
    end if;
    if tab in ('consumption_points','meters','invoices') then
      execute format('create policy v2_update_editor on public.%I for update to authenticated using (exists(select 1 from public.organization_members m where m.organization_id=%I.organization_id and m.user_id=(select auth.uid()) and m.role in (''owner'',''admin''))) with check (exists(select 1 from public.organization_members m where m.organization_id=%I.organization_id and m.user_id=(select auth.uid()) and m.role in (''owner'',''admin'')))',tab,tab,tab);
    end if;
    if tab='pdf_cleanup_queue' then
      execute format('create policy v2_delete_editor on public.%I for delete to authenticated using (exists(select 1 from public.organization_members m where m.organization_id=%I.organization_id and m.user_id=(select auth.uid()) and m.role in (''owner'',''admin'')))',tab,tab);
    end if;
  end loop;
end $$;
grant select,insert,update on public.consumption_points,public.meters to authenticated;
grant select on public.invoices to authenticated;
grant update(utility_name,installation_id) on public.invoices to authenticated;
grant select,insert,delete on public.pdf_cleanup_queue to authenticated;
-- Somente proprietários configuram organização; admins gerenciam locais/pontos/leituras.
revoke all on function public.fc_validate_point(),public.fc_validate_meter(),public.fc_validate_reading(),public.fc_sync_invoice(),public.fc_validate_invoice() from public,anon,authenticated;
revoke all on function public.fc_save_measurement(jsonb),public.fc_reserve_pdf(uuid,uuid,uuid),public.fc_pending_pdf_cleanup(uuid) from public,anon;
grant execute on function public.fc_save_measurement(jsonb),public.fc_reserve_pdf(uuid,uuid,uuid),public.fc_pending_pdf_cleanup(uuid) to authenticated;

-- Abortará a transação se qualquer dado anterior (incluindo timestamps/PDFs) divergir.
do $$ begin
  if (select count(*) from pg_temp.fc_v2_before)<>(select count(*) from public.readings) or exists(
    select * from pg_temp.fc_v2_before except
    select id,organization_id,location_id,resource,period_date,consumption,cost_brl,notes,
      created_by,created_at,updated_at,attachment_path,attachment_name from public.readings
  ) then raise exception 'Verificação de preservação falhou. A migração será revertida.'; end if;
end $$;

notify pgrst,'reload schema';
commit;
