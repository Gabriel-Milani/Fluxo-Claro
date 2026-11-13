-- FLUXOCLARO | Banco de dados e seguranca multiempresa
-- Execute UMA VEZ no SQL Editor de um projeto Supabase vazio.
-- Todas as tabelas habilitam Row Level Security (RLS).
-- A publishable/anon key pode ficar no frontend. NUNCA use a service_role key no frontend.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '' check (char_length(full_name) <= 120),
  created_at timestamptz not null default now()
);

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 100),
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner','admin','viewer')),
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create table if not exists public.locations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 2 and 100),
  kind text not null default 'outro' check (kind in ('comercio','escritorio','escola','condominio','outro')),
  description text not null default '' check (char_length(description) <= 300),
  created_at timestamptz not null default now(),
  unique (id, organization_id)
);

create table if not exists public.readings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null,
  resource text not null check (resource in ('water','energy')),
  period_date date not null check (extract(day from period_date) = 1),
  consumption numeric(12,3) not null check (consumption >= 0 and consumption <= 999999999),
  cost_brl numeric(12,2) check (cost_brl is null or (cost_brl >= 0 and cost_brl <= 999999999)),
  notes text not null default '' check (char_length(notes) <= 500),
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (location_id, resource, period_date),
  constraint readings_location_belongs_to_organization
    foreign key (location_id, organization_id)
    references public.locations(id, organization_id) on delete cascade
);

create index if not exists idx_members_user on public.organization_members(user_id);
create index if not exists idx_locations_org on public.locations(organization_id);
create index if not exists idx_readings_org_date on public.readings(organization_id, period_date desc);
create index if not exists idx_readings_location on public.readings(location_id, resource, period_date desc);

-- Perfil inicial (nunca necessario enviar nome como dado privilegiado do cliente).
create or replace function public.fluxoclaro_create_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, left(coalesce(new.raw_user_meta_data->>'name', ''),120))
  on conflict (id) do nothing;
  return new;
end;
$$;
drop trigger if exists fluxoclaro_profile_on_signup on auth.users;
create trigger fluxoclaro_profile_on_signup
  after insert on auth.users for each row execute function public.fluxoclaro_create_profile();

-- O criador recebe automaticamente o papel de proprietario.
-- Ninguem pode escolher ser membro de outra organizacao pelo browser.
create or replace function public.fluxoclaro_add_owner()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.organization_members (organization_id, user_id, role)
  values (new.id, new.created_by, 'owner');
  return new;
end;
$$;
drop trigger if exists fluxoclaro_owner_on_org_creation on public.organizations;
create trigger fluxoclaro_owner_on_org_creation
  after insert on public.organizations for each row execute function public.fluxoclaro_add_owner();

create or replace function public.fluxoclaro_touch_reading()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.created_by is distinct from old.created_by then
     raise exception 'Não é permitido alterar a organização ou autoria de um lançamento';
  end if;
  new.updated_at = now();
  return new;
end;
$$;
drop trigger if exists fluxoclaro_touch_reading on public.readings;
create trigger fluxoclaro_touch_reading
  before update on public.readings for each row execute function public.fluxoclaro_touch_reading();

alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.locations enable row level security;
alter table public.readings enable row level security;

-- Perfis: cada pessoa acessa apenas o proprio cadastro.
create policy "profile_read_own" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "profile_update_own" on public.profiles
  for update to authenticated using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- Participacoes: somente leitura da propria participacao.
-- INSERCAO/ALTERACAO de participacoes nao e concedida ao frontend.
create policy "member_read_own" on public.organization_members
  for select to authenticated using (user_id = (select auth.uid()));

-- Organizacoes: qualquer membro ve, apenas owner edita, criador cria.
create policy "org_read_member" on public.organizations
  for select to authenticated using (
    exists (select 1 from public.organization_members m
            where m.organization_id = organizations.id and m.user_id = (select auth.uid()))
  );
create policy "org_create_self" on public.organizations
  for insert to authenticated with check (created_by = (select auth.uid()));
create policy "org_update_owner" on public.organizations
  for update to authenticated
  using (exists (select 1 from public.organization_members m
                where m.organization_id = organizations.id and m.user_id = (select auth.uid()) and m.role = 'owner'))
  with check (created_by = (select auth.uid()) and exists
             (select 1 from public.organization_members m
              where m.organization_id = organizations.id and m.user_id = (select auth.uid()) and m.role = 'owner'));

-- Unidades: membros leem; owner/admin gerenciam.
create policy "locations_read_member" on public.locations
  for select to authenticated using (
    exists (select 1 from public.organization_members m
            where m.organization_id = locations.organization_id and m.user_id = (select auth.uid()))
  );
create policy "locations_insert_editor" on public.locations
  for insert to authenticated with check (
    exists (select 1 from public.organization_members m
            where m.organization_id = locations.organization_id and m.user_id = (select auth.uid()) and m.role in ('owner','admin'))
  );
create policy "locations_update_editor" on public.locations
  for update to authenticated
  using (exists (select 1 from public.organization_members m
                where m.organization_id = locations.organization_id and m.user_id = (select auth.uid()) and m.role in ('owner','admin')))
  with check (exists (select 1 from public.organization_members m
                     where m.organization_id = locations.organization_id and m.user_id = (select auth.uid()) and m.role in ('owner','admin')));
create policy "locations_delete_editor" on public.locations
  for delete to authenticated using (
    exists (select 1 from public.organization_members m
            where m.organization_id = locations.organization_id and m.user_id = (select auth.uid()) and m.role in ('owner','admin'))
  );

-- Leituras: a FK composta impede uso de uma unidade de outra organizacao.
create policy "readings_read_member" on public.readings
  for select to authenticated using (
    exists (select 1 from public.organization_members m
            where m.organization_id = readings.organization_id and m.user_id = (select auth.uid()))
  );
create policy "readings_insert_editor" on public.readings
  for insert to authenticated with check (
    created_by = (select auth.uid()) and
    exists (select 1 from public.organization_members m
            where m.organization_id = readings.organization_id and m.user_id = (select auth.uid()) and m.role in ('owner','admin'))
  );
create policy "readings_update_editor" on public.readings
  for update to authenticated
  using (exists (select 1 from public.organization_members m
                where m.organization_id = readings.organization_id and m.user_id = (select auth.uid()) and m.role in ('owner','admin')))
  with check (exists (select 1 from public.organization_members m
                     where m.organization_id = readings.organization_id and m.user_id = (select auth.uid()) and m.role in ('owner','admin')));
create policy "readings_delete_editor" on public.readings
  for delete to authenticated using (
    exists (select 1 from public.organization_members m
            where m.organization_id = readings.organization_id and m.user_id = (select auth.uid()) and m.role in ('owner','admin'))
  );

-- Acesso restrito a usuarios autenticados; consultas sempre passam por RLS.
revoke all on public.profiles, public.organizations, public.organization_members,
  public.locations, public.readings from anon;
grant select, update on public.profiles to authenticated;
grant select, insert, update on public.organizations to authenticated;
grant select on public.organization_members to authenticated;
grant select, insert, update, delete on public.locations, public.readings to authenticated;
revoke all on function public.fluxoclaro_create_profile() from public, anon, authenticated;
revoke all on function public.fluxoclaro_add_owner() from public, anon, authenticated;
revoke all on function public.fluxoclaro_touch_reading() from public, anon, authenticated;

-- Pronto. Crie a conta pelo site, entre e cadastre sua primeira organizacao.
