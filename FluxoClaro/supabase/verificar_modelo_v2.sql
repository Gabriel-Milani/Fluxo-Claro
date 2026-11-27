-- Verificação SOMENTE LEITURA para executar após a migração.
-- Não contém dados pessoais, alterações de permissões nem inserções de teste.
select 'leituras' as entidade,count(*) from public.readings
union all select 'pontos',count(*) from public.consumption_points
union all select 'medidores',count(*) from public.meters
union all select 'faturas',count(*) from public.invoices;

-- Todas as contagens abaixo devem ser ZERO.
select 'leituras_sem_ponto' as problema,count(*) from public.readings where point_id is null
union all
select 'faturas_fora_de_sincronia',count(*) from public.readings r full join public.invoices i on i.reading_id=r.id
where (r.has_invoice and i.id is null) or (i.id is not null and (r.id is null or not r.has_invoice or
  (r.organization_id,r.period_date,r.cost_brl,r.attachment_path,r.attachment_name)
  is distinct from (i.organization_id,i.reference_date,i.cost_brl,i.attachment_path,i.attachment_name)))
union all
select 'pontos_fora_do_local',count(*) from public.readings r join public.consumption_points p on p.id=r.point_id
where (r.organization_id,r.location_id,r.resource) is distinct from (p.organization_id,p.location_id,p.resource);

-- Todas as tabelas listadas devem ter RLS=true.
select c.relname,c.relrowsecurity as rls
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('organizations','organization_members','locations','consumption_points','meters','readings','invoices','pdf_cleanup_queue');

-- Deve continuar public=false, com limite de 10485760 bytes.
select id,public,file_size_limit,allowed_mime_types from storage.buckets where id='fluxoclaro-faturas';

-- Restrições e políticas podem ser inspecionadas sem abrir acesso anônimo.
select tablename,policyname,cmd,roles from pg_policies
where (schemaname='public' and tablename in ('consumption_points','meters','invoices','pdf_cleanup_queue'))
  or (schemaname='storage' and policyname like 'fc_pdf_%') order by tablename,policyname;
