import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,access} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const org='20000000-0000-4000-8000-000000000001',loc='30000000-0000-4000-8000-000000000001';
const general='60000000-0000-4000-8000-000000000001';
const fixtures={
  profiles:[{id:'10000000-0000-4000-8000-000000000001',full_name:'Pessoa de teste'}],
  organizations:[{id:org,name:'Condomínio de teste',kind:'condominio',metering_mode:'individual'}],
  organization_members:[{organization_id:org,role:'owner'}],
  locations:[{id:loc,organization_id:org,name:'Condomínio',kind:'condominio',location_type:'site',active:true}],
  consumption_points:[
    {id:general,organization_id:org,location_id:loc,name:'Hidrômetro geral',resource:'water',scope:'total',measurement_mode:'meter',active:true,utility_name:'Água teste',installation_id:'123'},
    {id:'60000000-0000-4000-8000-000000000002',organization_id:org,location_id:loc,name:'Apartamento 1',resource:'water',scope:'individual',parent_point_id:general,measurement_mode:'meter',active:true},
    {id:'60000000-0000-4000-8000-000000000003',organization_id:org,location_id:loc,name:'Energia comum',resource:'energy',scope:'common',measurement_mode:'bill',active:true}
  ],
  meters:[],readings:[],invoices:[],pdf_cleanup_queue:[]
};
// Adaptador apenas de testes. Nenhuma requisição de teste chega ao Supabase real.
const mockModule=`
export const isConfigured=true;
export const printError=e=>e.message||String(e);
const tables=${JSON.stringify(fixtures)};
const objects=new Map();
window.__test={tables,objects,failNext:false};
class Query {
 constructor(table){this.table=table;this.filters=[];this.op='select';}
 select(){return this;}eq(k,v){this.filters.push(r=>r[k]===v);return this;}
 in(k,v){this.filters.push(r=>v.includes(r[k]));return this;}
 order(){return this;}range(){return this;}limit(n){this.max=n;return this;}
 maybeSingle(){this.single=true;return this;}insert(p){this.op='insert';this.payload=p;return this;}
 update(p){this.op='update';this.payload=p;return this;}delete(){this.op='delete';return this;}
 then(resolve,reject){return Promise.resolve().then(()=>{
  if(window.__test.failNext){window.__test.failNext=false;return {data:null,error:{message:'Falha simulada de rede'}};}
  if(this.max===0&&window.__legacy)return {data:null,error:{code:'42703',message:'column kind does not exist'}};
  let rows=tables[this.table]||[];let selected=rows.filter(r=>this.filters.every(f=>f(r)));
  if(this.op==='insert'){const row={id:crypto.randomUUID(),active:true,created_at:new Date().toISOString(),...this.payload};rows.push(row);selected=[row];}
  if(this.op==='update')selected.forEach(r=>Object.assign(r,this.payload));
  if(this.op==='delete')tables[this.table]=rows.filter(r=>!selected.includes(r));
  if(this.max!==undefined)selected=selected.slice(0,this.max);
  return {data:this.single?selected[0]:structuredClone(selected),error:null};
 }).then(resolve,reject);}
}
export const db={from:table=>new Query(table),auth:{
 getSession:async()=>({data:{session:window.__unauthenticated?null:{}}}),
 getUser:async()=>({data:{user:window.__unauthenticated?null:{id:tables.profiles[0].id,email:'teste@example.com',user_metadata:{name:'Pessoa de teste'}}}}),
 signOut:async()=>({error:null})
},storage:{from:()=>({
 upload:async(path,file)=>{objects.set(path,file);return {error:null}},
 download:async path=>({data:objects.get(path)||new Blob(['%PDF-1.7\\nteste'],{type:'application/pdf'}),error:null}),
 remove:async paths=>{paths.forEach(path=>objects.delete(path));return {error:null}}
})},rpc:async(name,args)=>{
 if(window.__test.failNext){window.__test.failNext=false;return {data:null,error:{message:'Falha simulada de rede'}};}
 if(name==='fc_reserve_pdf'){const path=args.org_id+'/'+args.reading_id+'/'+args.object_id+'.pdf';tables.pdf_cleanup_queue.push({organization_id:args.org_id,path});return {data:path,error:null};}
 if(name==='fc_pending_pdf_cleanup')return {data:[],error:null};
 if(name==='fc_save_measurement'){
  const p=structuredClone(args.payload);let r=tables.readings.find(r=>r.id===p.id);
  if(r)Object.assign(r,p);else{r={...p,created_at:new Date().toISOString()};tables.readings.push(r);}
  r.coverage_point_ids=p.coverage_confirmed?tables.consumption_points.filter(x=>x.parent_point_id===p.point_id&&x.scope==='individual'&&x.active).map(x=>x.id):[];
  tables.invoices=tables.invoices.filter(i=>i.reading_id!==p.id);
  if(p.has_invoice)tables.invoices.push({id:p.id,reading_id:p.id,organization_id:p.organization_id,reference_date:p.period_date,cost_brl:p.cost_brl,attachment_path:p.attachment_path,attachment_name:p.attachment_name,utility_name:p.utility_name,installation_id:p.installation_id});
  return {data:p.id,error:null};
 }
 return {error:{message:'RPC de teste desconhecida'}};
}};
`;

test('fluxo no Chrome: locais, pontos, medidores, leitura/fatura, PDF e responsividade',async t=>{
  const root=fileURLToPath(new URL('..',import.meta.url));
  const server=createServer(async(req,res)=>{
    try{
      const path=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
      if(!path.startsWith(resolve(root)+ (process.platform==='win32'?'\\':'/'))){res.writeHead(403).end();return;}
      const data=await readFile(path);res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(path)]||'application/octet-stream');res.end(data);
    }catch{res.writeHead(404).end();}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const url=`http://127.0.0.1:${server.address().port}/app.html`;
  let executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if(!executablePath&&process.platform==='win32'){
    for(const path of ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'])try{await access(path);executablePath=path;break;}catch{}
  }
  const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/supabase-client.js',route=>route.fulfill({contentType:'text/javascript',body:mockModule}));
  await page.route('https://fonts.googleapis.com/**',route=>route.abort());
  await page.route('https://fonts.gstatic.com/**',route=>route.abort());
  await mkdir(resolve(root,'test-results'),{recursive:true});
  const screenshot=name=>page.screenshot({path:resolve(root,'test-results',name+'.png'),fullPage:true});
  const visible=selector=>page.locator(selector).waitFor({state:'visible'});
  try{
    await page.goto(url);await visible('#app-shell');
    await t.test('organização contextual e cadastro de local/apartamento',async()=>{
      await page.click('[data-view="settings"]');
      assert.equal(await page.inputValue('#org-kind-edit'),'condominio');assert.equal(await page.locator('#org-mode-edit-field').isVisible(),true);
      await page.click('[data-view="locations"]');await page.click('#new-location');
      await page.fill('#field-name','Apartamento 2');await page.selectOption('#field-location-type','apartment');await page.click('#modal-submit');
      await page.locator('#modal-overlay').waitFor({state:'hidden'});assert.ok((await page.textContent('#locations-grid')).includes('Apartamento 2'));
    });
    await t.test('novo ponto individual vinculado ao geral',async()=>{
      await page.click('[data-view="points"]');await page.click('#new-point');
      await page.fill('#field-name','Água apartamento 2');await page.selectOption('#field-scope','individual');await page.selectOption('#field-parent',general);await page.selectOption('#field-measurement','meter');
      await page.click('#modal-submit');await page.locator('#modal-overlay').waitFor({state:'hidden'});
      assert.ok((await page.textContent('#points-grid')).includes('Incluído em: Hidrômetro geral'));
    });
    await t.test('instalação, retirada e substituição de medidor',async()=>{
      await page.click(`[data-new-meter="${general}"]`);await page.fill('#field-identifier','H-001');await page.fill('#field-installed','2026-01-01');await page.click('#modal-submit');
      await page.locator('#modal-overlay').waitFor({state:'hidden'});
      const oldId=await page.evaluate(()=>window.__test.tables.meters[0].id);
      await page.click(`[data-retire-meter="${oldId}"]`);await page.fill('#field-retired','2026-11-30');await page.click('#modal-submit');await page.locator('#modal-overlay').waitFor({state:'hidden'});
      await page.click(`[data-new-meter="${general}"]`);await page.fill('#field-identifier','H-002');await page.fill('#field-installed','2026-12-01');await page.click('#modal-submit');await page.locator('#modal-overlay').waitFor({state:'hidden'});
      assert.ok((await page.textContent('#points-grid')).includes('H-001'));assert.ok((await page.textContent('#points-grid')).includes('H-002'));
    });
    let readingId,oldPath;
    await t.test('grava leitura + fatura/PDF e abre próximo mês com valores limpos',async()=>{
      await page.click(`[data-quick-reading="${general}"]`);
      await page.fill('#field-month','2026-11');await page.fill('#field-start','2026-11-01');await page.fill('#field-end','2026-11-30');await page.fill('#field-consumption','300');
      const oldMeter=await page.evaluate(()=>window.__test.tables.meters[0].id);await page.selectOption('#field-meter',oldMeter);
      await page.check('#field-coverage');await page.check('#field-has-invoice');await page.selectOption('#field-source','invoice');await page.fill('#field-cost','600');
      await page.setInputFiles('#field-bill-pdf',{name:'fatura-teste.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7\nteste')});
      await screenshot('desktop-formulario');
      await page.click('#modal-save-next');
      await page.waitForFunction(()=>document.querySelector('#field-month')?.value==='2026-12');
      assert.equal(await page.inputValue('#field-point'),general);assert.equal(await page.inputValue('#field-consumption'),'');assert.equal(await page.inputValue('#field-cost'),'');assert.equal(await page.inputValue('#field-bill-pdf'),'');
      const row=await page.evaluate(()=>window.__test.tables.readings[0]);readingId=row.id;oldPath=row.attachment_path;
      assert.ok(row.has_invoice);assert.ok(row.meter_id);assert.equal(row.coverage_point_ids.length,2);
      await page.click('#modal-cancel');
    });
    await t.test('recupera PDF privado, troca arquivo e mantém edição',async()=>{
      await page.click('[data-view="readings"]');
      const downloadPromise=page.waitForEvent('download');await page.click(`#readings-table [data-download-bill="${readingId}"]`);
      const download=await downloadPromise;assert.equal(download.suggestedFilename(),'fatura-teste.pdf');
      await page.click(`[data-edit-reading="${readingId}"]`);assert.equal(await page.inputValue('#field-consumption'),'300');
      await page.fill('#field-consumption','310');await page.setInputFiles('#field-bill-pdf',{name:'fatura-corrigida.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7\ncorrigida')});
      await page.click('#modal-submit');await page.locator('#modal-overlay').waitFor({state:'hidden'});
      assert.ok((await page.textContent('#readings-table')).includes('fatura-corrigida.pdf'));
      assert.equal(await page.evaluate(path=>window.__test.objects.has(path),oldPath),false);
    });
    await t.test('falha de rede preserva o formulário e não duplica gravações',async()=>{
      await page.click(`[data-edit-reading="${readingId}"]`);await page.fill('#field-consumption','320');
      await page.evaluate(()=>window.__test.failNext=true);await page.click('#modal-submit');
      await page.getByText('Falha simulada de rede',{exact:true}).waitFor();assert.equal(await page.inputValue('#field-consumption'),'320');
      assert.equal(await page.evaluate(()=>window.__test.tables.readings.length),1);await page.click('#modal-cancel');
    });
    await t.test('dashboard e filtros em desktop e celular sem overflow de página',async()=>{
      await page.selectOption('#readings-pdf','no');assert.ok((await page.textContent('#readings-table')).includes('Nenhum lançamento'));await page.click('#clear-reading-filters');
      await page.click('[data-view="overview"]');await page.fill('#overview-month','2026-11');await page.dispatchEvent('#overview-month','change');
      assert.equal((await page.textContent('#water-value')).trim(),'310');assert.ok((await page.textContent('#reconciliation')).includes('Faltam lançamentos individuais'));
      await screenshot('desktop-dashboard');
      for(const viewport of [{width:768,height:1024},{width:390,height:844}]){
        await page.setViewportSize(viewport);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
        await screenshot(viewport.width===390?'mobile-dashboard':'tablet-dashboard');
      }
      await page.click('#top-new-reading');await visible('#modal-overlay');
      await screenshot('mobile-formulario');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    });
    assert.deepEqual(errors,[]);
    await t.test('deploy anterior à migração abre o painel legado',async()=>{
      const legacy=await browser.newPage();await legacy.addInitScript(()=>window.__legacy=true);
      await legacy.route('**/supabase-client.js',route=>route.fulfill({contentType:'text/javascript',body:mockModule}));
      await legacy.route('https://fonts.googleapis.com/**',route=>route.abort());
      await legacy.goto(url);await legacy.locator('#app-shell').waitFor({state:'visible'});
      assert.equal(await legacy.locator('[data-view="points"]').isVisible(),false);
      await legacy.click('#top-new-reading');assert.equal(await legacy.locator('#field-bill-pdf').isVisible(),true);
      await legacy.close();
    });
    await t.test('sessão ausente é encaminhada ao login sem consultar tabelas privadas',async()=>{
      const guest=await browser.newPage();await guest.addInitScript(()=>window.__unauthenticated=true);
      await guest.route('**/supabase-client.js',route=>route.fulfill({contentType:'text/javascript',body:mockModule}));
      await guest.route('https://fonts.googleapis.com/**',route=>route.abort());
      await guest.goto(url);await guest.waitForURL('**/entrar.html');await guest.close();
    });
  }finally{await browser.close();await new Promise(r=>server.close(r));}
});
