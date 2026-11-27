import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const file=path=>readFile(new URL(path,import.meta.url),'utf8');
const ids={userA:'10000000-0000-4000-8000-000000000001',userB:'10000000-0000-4000-8000-000000000002',viewer:'10000000-0000-4000-8000-000000000003',orgA:'20000000-0000-4000-8000-000000000001',orgB:'20000000-0000-4000-8000-000000000002',locA:'30000000-0000-4000-8000-000000000001',locB:'30000000-0000-4000-8000-000000000002',reading:'40000000-0000-4000-8000-000000000001'};

test('migração incremental, transações e isolamento PostgreSQL real (PGlite)',async t=>{
  const db=new PGlite();
  try{
    await db.exec(`create role anon; create role authenticated;
      create schema auth;create schema storage;
      create table auth.users(id uuid primary key,raw_user_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
      alter table storage.objects enable row level security;
      grant usage on schema public,auth,storage to authenticated,anon;
      grant select,insert,delete on storage.objects to authenticated;`);
    await db.exec((await file('../supabase/schema.sql')).replace('create extension if not exists pgcrypto;',''));
    await db.exec(await file('fixtures/pdf-v1.sql'));
    const path=`${ids.orgA}/${ids.reading}/50000000-0000-4000-8000-000000000001.pdf`;
    await db.query(`insert into auth.users(id) values($1),($2),($3)`,[ids.userA,ids.userB,ids.viewer]);
    await db.query(`insert into organizations(id,name,created_by) values($1,'Organização A',$2),($3,'Organização B',$4)`,[ids.orgA,ids.userA,ids.orgB,ids.userB]);
    await db.query(`insert into organization_members(organization_id,user_id,role) values($1,$2,'viewer')`,[ids.orgA,ids.viewer]);
    await db.query(`insert into locations(id,organization_id,name) values($1,$2,'Local A'),($3,$4,'Local B')`,[ids.locA,ids.orgA,ids.locB,ids.orgB]);
    await db.query(`insert into readings(id,organization_id,location_id,resource,period_date,consumption,cost_brl,notes,created_by,attachment_path,attachment_name) values($1,$2,$3,'water','2026-10-01',42,150,'Histórico preservado',$4,$5,'fatura antiga.pdf')`,[ids.reading,ids.orgA,ids.locA,ids.userA,path]);
    await db.query(`insert into storage.objects(bucket_id,name) values('fluxoclaro-faturas',$1)`,[path]);
    const before=(await db.query('select id,organization_id,location_id,resource,period_date,consumption,cost_brl,notes,created_by,created_at,updated_at,attachment_path,attachment_name from readings')).rows;
    await db.exec(await file('../supabase/2026-11-27_modelo_consumo_v2.sql'));
    await t.test('script de conferência executa e retorna zero inconsistências após migrar',async()=>{
      const result=await db.exec(await file('../supabase/verificar_modelo_v2.sql'));
      assert.ok(result[1].rows.every(r=>Number(r.count)===0));
      assert.ok(result[2].rows.every(r=>r.rls));
      assert.equal(result[3].rows[0].public,false);
    });
    await t.test('preserva todos os campos anteriores e vincula fatura/arquivo sem movê-lo',async()=>{
      assert.deepEqual((await db.query('select id,organization_id,location_id,resource,period_date,consumption,cost_brl,notes,created_by,created_at,updated_at,attachment_path,attachment_name from readings')).rows,before);
      const r=(await db.query('select * from readings')).rows[0];assert.ok(r.point_id);assert.equal(r.period_start,null);
      const inv=(await db.query('select * from invoices')).rows[0];assert.equal(inv.id,ids.reading);assert.equal(inv.attachment_path,path);
    });
    const as=async user=>{await db.exec('reset role');await db.query(`select set_config('request.jwt.claim.sub',$1,false)`,[user]);await db.exec('set role authenticated');};
    await as(ids.userA);
    const makePoint=async(name,resource='water',scope='independent',parent=null)=>{
      const result=await db.query(`insert into consumption_points(organization_id,location_id,name,resource,scope,parent_point_id) values($1,$2,$3,$4,$5,$6) returning id`,[ids.orgA,ids.locA,name,resource,scope,parent]);return result.rows[0].id;
    };
    const general=await makePoint('Hidrômetro geral','water','total');
    const individual=await makePoint('Apartamento 1','water','individual',general);
    const other=await makePoint('Instalação B','energy');
    const payload={id:'40000000-0000-4000-8000-000000000002',operation:'insert',organization_id:ids.orgA,location_id:ids.locA,point_id:general,resource:'water',period_date:'2026-11-01',period_start:'2026-11-01',period_end:'2026-11-30',consumption:300,cost_brl:600,source:'invoice',has_invoice:true,coverage_confirmed:true,notes:'',meter_id:null,attachment_path:null,attachment_name:null,utility_name:'Concessionária',installation_id:'ABC'};
    const save=p=>db.query(`select fc_save_measurement($1::jsonb) id`,[JSON.stringify(p)]);
    await t.test('salva leitura e fatura atomicamente e congela cobertura',async()=>{
      await save(payload);
      const r=(await db.query(`select * from readings where id=$1`,[payload.id])).rows[0];assert.deepEqual(r.coverage_point_ids,[individual]);
      const inv=(await db.query('select * from invoices where id=$1',[payload.id])).rows[0];assert.equal(inv.utility_name,'Concessionária');assert.equal(Number(inv.cost_brl),600);
    });
    await t.test('vários pontos por local/mês, duplicidade bloqueada e edição permitida',async()=>{
      await save({...payload,id:'40000000-0000-4000-8000-000000000003',point_id:individual,coverage_confirmed:false,consumption:260,installation_id:'APTO-1'});
      await assert.rejects(()=>save({...payload,id:'40000000-0000-4000-8000-000000000004'}),/duplicate key|sobrepõe/);
      await save({...payload,operation:'update',consumption:301});
      assert.equal(Number((await db.query('select consumption from readings where id=$1',[payload.id])).rows[0].consumption),301);
    });
    await t.test('erro nos metadados da fatura reverte também a leitura',async()=>{
      await assert.rejects(()=>save({...payload,operation:'update',consumption:999,utility_name:'x'.repeat(121)}),/check constraint/);
      assert.equal(Number((await db.query('select consumption from readings where id=$1',[payload.id])).rows[0].consumption),301);
    });
    await t.test('mesma fatura identificada em pontos distintos é bloqueada sem deixar leitura órfã',async()=>{
      const duplicate=await makePoint('Conta duplicada');
      await assert.rejects(()=>save({...payload,id:'40000000-0000-4000-8000-000000000008',point_id:duplicate,coverage_confirmed:false}),/Já existe fatura/);
      assert.equal((await db.query('select * from readings where point_id=$1',[duplicate])).rows.length,0);
    });
    await t.test('períodos sobrepostos e datas inválidas são recusados no servidor',async()=>{
      await assert.rejects(()=>save({...payload,id:'40000000-0000-4000-8000-000000000004',period_date:'2026-12-01',period_start:'2026-11-20',period_end:'2026-12-20'}),/sobrepõe/);
      await assert.rejects(()=>save({...payload,operation:'update',period_end:'2026-10-01'}),/check constraint/);
    });
    await t.test('subponto incompatível, alteração da estrutura com histórico e medidor de outro ponto são recusados',async()=>{
      await assert.rejects(()=>db.query(`update consumption_points set parent_point_id=$1 where id=$2`,[general,other]),/foreign key|constraint/);
      await assert.rejects(()=>db.query(`update consumption_points set scope='independent' where id=$1`,[general]),/histórico/);
      const meter=(await db.query(`insert into meters(organization_id,point_id,identifier,installed_on) values($1,$2,'E-123','2026-01-01') returning id`,[ids.orgA,other])).rows[0].id;
      await assert.rejects(()=>save({...payload,operation:'update',meter_id:meter}),/Medidor incompatível/);
    });
    await t.test('troca de medidor preserva leituras anteriores e rejeita sobreposição',async()=>{
      const m=(await db.query(`insert into meters(organization_id,point_id,identifier,installed_on,retired_on) values($1,$2,'H-ANTIGO','2026-01-01','2026-11-30') returning id`,[ids.orgA,general])).rows[0].id;
      await save({...payload,operation:'update',meter_id:m});
      await assert.rejects(()=>db.query(`insert into meters(organization_id,point_id,identifier,installed_on) values($1,$2,'SOBREPOSTO','2026-11-30')`,[ids.orgA,general]),/sobrepostas/);
      await db.query(`insert into meters(organization_id,point_id,identifier,installed_on) values($1,$2,'H-NOVO','2026-12-01')`,[ids.orgA,general]);
      assert.equal((await db.query('select meter_id from readings where id=$1',[payload.id])).rows[0].meter_id,m);
      await assert.rejects(()=>db.query(`update meters set retired_on='2026-11-15' where id=$1`,[m]),/invalidar/);
    });
    await t.test('PDF privado: organização B não consulta nem altera dados ou documentos de A',async()=>{
      await as(ids.userB);
      for(const table of ['readings','invoices','consumption_points','meters','pdf_cleanup_queue'])assert.equal((await db.query(`select * from ${table} where organization_id=$1`,[ids.orgA])).rows.length,0);
      assert.equal((await db.query('select * from storage.objects where name=$1',[path])).rows.length,0);
      await assert.rejects(()=>save({...payload,operation:'update'}),/acesso negado/);
      await assert.rejects(()=>save({...payload,id:'40000000-0000-4000-8000-000000000009'}),/row-level security|organização/);
      await assert.rejects(()=>db.query(`select fc_reserve_pdf($1,$2,gen_random_uuid())`,[ids.orgA,ids.reading]),/row-level security/);
      await assert.rejects(()=>db.query(`insert into readings(organization_id,location_id,point_id,resource,period_date,consumption,created_by) values($1,$2,$3,'water','2027-01-01',1,$4)`,[ids.orgB,ids.locB,general,ids.userB]),/organização|constraint/);
    });
    await t.test('viewer lê mas não grava; anônimo não executa RPC',async()=>{
      await as(ids.viewer);assert.ok((await db.query('select * from invoices')).rows.length);
      await assert.rejects(()=>save({...payload,operation:'update'}),/acesso negado/);
      await assert.rejects(()=>makePoint('Sem permissão'),/row-level security/);
      await db.exec('reset role;set role anon');await assert.rejects(()=>save(payload),/permission denied/);
    });
    await t.test('fila de limpeza protege PDFs vinculados e registra substituição/exclusão',async()=>{
      await as(ids.userA);
      const pending=(await db.query('select fc_reserve_pdf($1,$2,gen_random_uuid()) path',[ids.orgA,payload.id])).rows[0].path;
      await save({...payload,operation:'update',attachment_path:pending,attachment_name:'nova.pdf'});
      assert.equal((await db.query('select attachment_path from invoices where id=$1',[payload.id])).rows[0].attachment_path,pending);
      await db.exec('reset role');await db.exec(`update pdf_cleanup_queue set created_at=now()-interval '2 hours'`);await as(ids.userA);
      assert.ok(!(await db.query('select * from fc_pending_pdf_cleanup($1)',[ids.orgA])).rows.some(q=>q.path===pending));
      await save({...payload,operation:'update',attachment_path:null,attachment_name:null});
      assert.ok((await db.query('select * from fc_pending_pdf_cleanup($1)',[ids.orgA])).rows.some(q=>q.path===pending));
      await db.query('delete from readings where id=$1',[ids.reading]);
      assert.equal((await db.query('select * from invoices where id=$1',[ids.reading])).rows.length,0);
      assert.ok((await db.query('select * from pdf_cleanup_queue where path=$1',[path])).rows.length);
    });
    await t.test('cliente anterior continua gravando com ponto/fatura automáticos',async()=>{
      await db.query(`insert into readings(organization_id,location_id,resource,period_date,consumption,cost_brl,created_by) values($1,$2,'energy','2026-12-01',50,80,$3)`,[ids.orgA,ids.locA,ids.userA]);
      const rs=(await db.query(`select * from readings where resource='energy'`)).rows;assert.equal(rs.length,1);assert.ok(rs[0].point_id);
      assert.equal((await db.query('select * from invoices where reading_id=$1',[rs[0].id])).rows.length,1);
    });
  }finally{await db.close();}
});
