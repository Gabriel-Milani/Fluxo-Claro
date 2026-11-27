-- FLUXOCLARO - MIGRACAO: FATURAS PDF PRIVADAS
-- Execute apenas este arquivo no SQL Editor do projeto Supabase EXISTENTE.
-- Nao execute novamente o schema.sql inicial.
-- Esta migracao preserva todas as leituras e unidades existentes.

-- 1) Metadados do PDF associado a cada leitura
alter table public.readings
  add column if not exists attachment_path text,
  add column if not exists attachment_name text;

-- Impede anexar um caminho que pertence a outra organizacao ou a outro registro.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname='fluxoclaro_readings_pdf_path'
      and conrelid='public.readings'::regclass
  ) then
    alter table public.readings
      add constraint fluxoclaro_readings_pdf_path check (
        (attachment_path is null and attachment_name is null)
        or (
          attachment_path is not null
          and attachment_name is not null
          and char_length(attachment_name) between 1 and 180
          and attachment_path ~ (
            '^' || organization_id::text || '/' || id::text ||
            '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$'
          )
        )
      );
  end if;
end $$;

-- 2) Bucket restrito aos PDFs; nao habilitar acesso publico.
-- OBS: se houver bucket com o mesmo ID, sua configuracao de privacidade sera reforcada.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('fluxoclaro-faturas','fluxoclaro-faturas',false,10485760,array['application/pdf'])
on conflict (id) do update set
  public=false,
  file_size_limit=10485760,
  allowed_mime_types=array['application/pdf'];

-- 3) As pastas usam orgId/readingId/arquivo.pdf. A autorizacao ocorre no banco.
-- Leitura para qualquer membro da organizacao (bucket continua privado).
drop policy if exists "fc_pdf_read_member" on storage.objects;
create policy "fc_pdf_read_member" on storage.objects
for select to authenticated
using (
  bucket_id='fluxoclaro-faturas'
  and exists (
    select 1 from public.organization_members m
    where m.organization_id::text=split_part(name,'/',1)
      and m.user_id=(select auth.uid())
  )
);

-- Upload e exclusao apenas para proprietarios e administradores.
drop policy if exists "fc_pdf_insert_editor" on storage.objects;
create policy "fc_pdf_insert_editor" on storage.objects
for insert to authenticated
with check (
  bucket_id='fluxoclaro-faturas'
  and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$'
  and exists (
    select 1 from public.organization_members m
    where m.organization_id::text=split_part(name,'/',1)
      and m.user_id=(select auth.uid())
      and m.role in ('owner','admin')
  )
);

drop policy if exists "fc_pdf_delete_editor" on storage.objects;
create policy "fc_pdf_delete_editor" on storage.objects
for delete to authenticated
using (
  bucket_id='fluxoclaro-faturas'
  and exists (
    select 1 from public.organization_members m
    where m.organization_id::text=split_part(name,'/',1)
      and m.user_id=(select auth.uid())
      and m.role in ('owner','admin')
  )
);

-- Teste rapido para o SQL Editor:
-- select id,name,public,file_size_limit from storage.buckets where id='fluxoclaro-faturas';
-- select column_name from information_schema.columns where table_schema='public' and table_name='readings' and column_name like 'attachment_%';
