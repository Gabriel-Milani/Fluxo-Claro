import { db, isConfigured, printError } from './supabase-client.js';
import { summarize, summaryDifference, difference, reconcile, validateMeasurement } from './consumption.js';

// FluxoClaro SaaS: somente dados reais retornados do banco. Autorizacao no PostgreSQL (RLS).
const $ = (id) => document.getElementById(id);
const money = (n) => new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n);
const number = (n,dec=1) => new Intl.NumberFormat('pt-BR',{maximumFractionDigits:dec,minimumFractionDigits:0}).format(n);
const escapeHtml = (s='') => String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const currentMonth = () => { const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; };
const offsetMonth = (month,off) => { const [y,m]=month.split('-').map(Number);const d=new Date(y,m-1+off,1);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; };
const monthDate = (month) => `${month}-01`;
const displayMonth = (month) => {if(!month) return '—';const [y,m]=month.substring(0,7).split('-').map(Number);return new Intl.DateTimeFormat('pt-BR',{month:'short',year:'numeric'}).format(new Date(y,m-1,1)).replace('.','');};
const resourceName = (r) => r === 'water' ? 'Água' : 'Energia';
const resourceUnit = (r) => r === 'water' ? 'm³' : 'kWh';
const BILL_BUCKET = 'fluxoclaro-faturas';
const MAX_BILL_SIZE = 10 * 1024 * 1024; // 10 MB por PDF
const state = { user:null, profile:null, orgs:[], org:null, memberships:[], locations:[], readings:[], points:[], meters:[], invoices:[], view:'overview', chart:'water', month:currentMonth(), modal:null, busy:false };

function notify(text, error=false) {
  while($('toast-area').children.length>=3)$('toast-area').firstElementChild.remove();
  const el=document.createElement('div');el.className=`toast${error?' error':''}`;el.textContent=text;$('toast-area').append(el);
  setTimeout(()=>el.remove(),6000);
}
function loading(show,text='Preparando seu ambiente...'){ $('loading').hidden=!show;if(show)$('loading').querySelector('p').textContent=text; }
function storageGet(k){try{return localStorage.getItem(k)}catch{return null}}
function storageSet(k,v){try{localStorage.setItem(k,v)}catch{}}
function optionsHtml(items,selected){return items.map(o=>`<option value="${escapeHtml(o.value)}" ${o.value===selected?'selected':''}>${escapeHtml(o.label)}</option>`).join('');}
function canWrite(){const member=state.memberships.find(m=>m.organization_id===state.org?.id);return member?.role === 'owner' || member?.role === 'admin';}
function selectOrg(id){return state.orgs.find(o=>o.id===id) || state.orgs[0] || null;}

async function requireSession() {
  if (!isConfigured) { loading(false);$('loading').hidden=false;$('loading').innerHTML='<div class="load-brand">fluxo<span>claro.</span></div><p style="max-width:410px;text-align:center">O projeto ainda não está conectado ao Supabase. Preencha o arquivo <b>supabase-config.js</b> e execute o SQL do banco antes de usar o painel.</p><a href="index.html" style="color:#79dfc1">Voltar ao site</a>';return false; }
  const {data,error}=await db.auth.getUser();
  if (error || !data.user){location.replace('entrar.html');return false;}
  state.user=data.user;
  const {data:profile}=await db.from('profiles').select('id,full_name').eq('id',state.user.id).maybeSingle();
  state.profile=profile;
  const name=profile?.full_name || data.user.user_metadata?.name || data.user.email?.split('@')[0] || 'Usuário';
  $('user-name').textContent=name;
  $('user-avatar').textContent=name.trim().slice(0,1).toUpperCase();
  $('user-email').textContent=state.user.email||'';
  $('profile-email').textContent=state.user.email||'';
  $('profile-name').value=name;
  return true;
}


function setDelta(id,diff){
  const el=$(id);el.className='kpi-foot';
  if(diff===null){el.textContent='Sem comparação completa com o mês anterior';return;}
  if(Math.abs(diff)<.05){el.textContent='Estável em relação ao mês anterior';return;}
  el.classList.add(diff>0?'up':'down');el.textContent=`${diff>0?'↑':'↓'} ${number(Math.abs(diff),1)}% em relação ao mês anterior`;
}

function renderChart(){
  const resource=state.chart,months=Array.from({length:8},(_,i)=>offsetMonth(state.month,i-7));
  const vals=months.map(month=>{const s=summary(month,resource);return s.count?s.total:null});
  $('chart-caption').textContent=`Consumo de ${resource==='water'?'água (m³)':'energia (kWh)'}`;
  document.querySelectorAll('[data-chart]').forEach(b=>b.classList.toggle('active',b.dataset.chart===resource));
  if(!vals.some(v=>v!==null)){$('consumption-chart').innerHTML='<div class="chart-empty">Sem lançamentos nesse intervalo.<br>Registre seus consumos mensais para visualizar o gráfico.</div>';return;}
  const max=Math.max(1,...vals.filter(v=>v!==null));
  const lines=[0,.25,.5,.75,1].map(t=>{
    const y=185-145*t;
    return `<line x1="45" y1="${y}" x2="725" y2="${y}" stroke="#e7eff3" stroke-dasharray="4 5"/><text x="37" y="${y+4}" font-size="10" fill="#9aabb5" text-anchor="end">${escapeHtml(number(max*t,0))}</text>`;
  }).join('');
  const bars=months.map((month,i)=>{
    const x=57+i*84, v=vals[i];
    const label=escapeHtml(displayMonth(month).split(' ')[0]);
    const valLabel=v===null?'—':number(v,1);
    const height=v===null?0:Math.max(2,(v/max)*141);
    const rect=v===null?`<rect x="${x}" y="176" width="39" height="8" rx="3" fill="#e9eff2"/>`:`<rect x="${x}" y="${185-height}" width="39" height="${height}" rx="5" fill="url(#barGrad)"><title>${escapeHtml(month)}: ${escapeHtml(valLabel)} ${resourceUnit(resource)}</title></rect>`;
    return `${rect}<text x="${x+19}" y="205" text-anchor="middle" font-size="11" fill="#8b9fab">${label}</text>`;
  }).join('');
  $('consumption-chart').innerHTML=`<svg role="img" aria-label="Consumo mensal dos últimos oito meses" class="chart-visual" viewBox="0 0 740 218" preserveAspectRatio="xMidYMid meet"><defs><linearGradient id="barGrad" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#31c2aa"/><stop offset="1" stop-color="#1978b3"/></linearGradient></defs>${lines}${bars}</svg>`;
}

async function validateBillPdf(file){
  if(!file)return;
  if(file.size===0 || file.size>MAX_BILL_SIZE)throw Error('O PDF precisa ter até 10 MB e não pode estar vazio.');
  if(!/\.pdf$/i.test(file.name) || (file.type && !['application/pdf','application/octet-stream'].includes(file.type)))throw Error('Selecione um arquivo PDF válido.');
  // Uma checagem simples do cabecalho evita extensoes trocadas, sem substituir verificacao antimalware.
  const signature=new TextDecoder().decode(await file.slice(0,1024).arrayBuffer());
  if(!signature.includes('%PDF-'))throw Error('Esse arquivo não contém um cabeçalho de PDF válido.');
}

async function downloadBill(readingId){
  const r=state.readings.find(entry=>entry.id===readingId);
  if(!r?.attachment_path){notify('Fatura indisponível para este lançamento.',true);return;}
  try{
    const {data,error}=await db.storage.from(BILL_BUCKET).download(r.attachment_path);
    if(error)throw error;
    const blobUrl=URL.createObjectURL(data);
    const link=document.createElement('a');
    link.href=blobUrl;
    link.download=(r.attachment_name||`fluxoclaro-fatura-${r.period_date}.pdf`).replace(/[\\/]/g,'_');
    document.body.appendChild(link);
    link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(blobUrl),60000);
  }catch(err){notify(`Não foi possível baixar o PDF: ${printError(err)}`,true);}
}

function csvCell(value){let v=String(value??'');if(/^[\s]*[=+@\-]/.test(v))v="'"+v;return `"${v.replaceAll('"','""')}"`;}

function closeMobile(){$('sidebar').classList.remove('open');$('mobile-shade').hidden=true;}

const kinds={condominio:'Condomínio',comercio:'Comércio',escritorio:'Escritório',escola:'Escola',outro:'Outro'};
const modes={collective:'Coletiva',individual:'Individualizada',mixed:'Mista',not_informed:'Não informada'};
const locationTypes={site:'Estabelecimento',building:'Prédio',block:'Bloco',apartment:'Apartamento',common:'Área comum',other:'Outro'};
const scopes={total:'Geral / coletivo',individual:'Individual',common:'Área comum',independent:'Instalação independente'};
const measurements={meter:'Medidor próprio',shared:'Medição compartilhada',bill:'Somente fatura'};
const sources={manual:'Informado manualmente',invoice:'Fatura da concessionária',other:'Outra fonte'};
const enumOptions=(items,selected)=>optionsHtml(Object.entries(items).map(([value,label])=>({value,label})),selected);
const pointById=id=>state.points.find(p=>p.id===id);
const summary=(month,resource)=>summarize(state.readings,state.points,month,resource);
const isOwner=()=>state.memberships.some(m=>m.organization_id===state.org?.id&&m.role==='owner');
const field=(id,label,control,help='')=>`<div class="field"><label for="${id}">${label}</label>${control}${help?`<p class="helper">${help}</p>`:''}</div>`;
const input=(id,value='',attrs='')=>`<input id="${id}" value="${escapeHtml(value??'')}" ${attrs}/>`;
const select=(id,options,attrs='')=>`<select id="${id}" ${attrs}>${options}</select>`;
const empty=text=>`<div class="empty-state"><p>${escapeHtml(text)}</p></div>`;

async function allRows(table,orgId,columns='*'){
  const all=[];
  for(let page=0;;page++){
    const {data,error}=await db.from(table).select(columns).eq('organization_id',orgId).order('id').range(page*1000,page*1000+999);
    if(error)throw error;
    all.push(...data);
    if(data.length<1000)return all;
    if(all.length>=50000)throw Error('Esta organização atingiu o limite de 50.000 registros para análise local. Nenhum total parcial foi exibido.');
  }
}
async function loadOrganizations(preferId){
  const {data:members,error}=await db.from('organization_members').select('organization_id,role');
  if(error)throw error;
  state.memberships=members||[];
  if(!members?.length){state.orgs=[];state.org=null;showOnboard();return;}
  const result=await db.from('organizations').select('id,name,kind,metering_mode,created_at').in('id',members.map(m=>m.organization_id)).order('name');
  if(result.error)throw result.error;
  state.orgs=result.data;state.org=selectOrg(preferId||storageGet('fluxoclaro_org'));
  if(!state.org){showOnboard();return;}
  storageSet('fluxoclaro_org',state.org.id);
  $('org-select').innerHTML=optionsHtml(state.orgs.map(o=>({value:o.id,label:o.name})),state.org.id);
  $('org-title').textContent=state.org.name;
  $('role-name').textContent=({owner:'Proprietário',admin:'Administrador',viewer:'Visualização'})[members.find(m=>m.organization_id===state.org.id)?.role]||'Membro';
  $('onboard').hidden=true;$('app-shell').hidden=false;
  await loadData();
}
function showOnboard(){$('app-shell').hidden=true;$('onboard').hidden=false;loading(false);$('first-org-name').focus();}
async function loadData(){
  if(!state.org)return;
  const orgId=state.org.id;
  const [locations,points,meters,readings,invoices]=await Promise.all(['locations','consumption_points','meters','readings','invoices'].map(table=>allRows(table,orgId)));
  if(state.org.id!==orgId)return;
  state.locations=locations;state.points=points;state.meters=meters;state.invoices=invoices;
  const invoiceMap=new Map(invoices.map(i=>[i.reading_id,i]));
  // Fatura é a fonte de custo/PDF no modelo novo; os campos antigos são apenas espelho.
  state.readings=readings.map(r=>({...r,cost_brl:invoiceMap.get(r.id)?.cost_brl??null,
    attachment_path:invoiceMap.get(r.id)?.attachment_path??null,attachment_name:invoiceMap.get(r.id)?.attachment_name??null}));
  $('location-count').textContent=`${locations.filter(l=>l.active).length} locais ativos`;
  $('reading-count').textContent=`${readings.length} lançamentos`;
  populateFilters();renderCurrentView();loading(false);
  for(const id of ['top-new-reading','new-reading','new-location','new-point'])$(id).hidden=!canWrite();
}
function renderCurrentView(){
  ({overview:renderOverview,readings:renderReadings,locations:renderLocations,points:renderPoints,settings:renderSettings})[state.view]?.();
}
function showView(view){
  state.view=view;
  for(const el of document.querySelectorAll('.view'))el.hidden=el.id!==`view-${view}`;
  for(const b of document.querySelectorAll('[data-view]'))b.classList.toggle('active',b.dataset.view===view);
  $('breadcrumb-current').textContent=({overview:'Visão geral',readings:'Lançamentos',locations:'Locais / unidades',points:'Pontos de consumo',settings:'Configurações'})[view];
  closeMobile();renderCurrentView();window.scrollTo(0,0);
}
function renderOverview(){
  $('overview-month').value=state.month;
  for(const resource of ['water','energy']){
    const s=summary(state.month,resource);
    $(`${resource}-value`).textContent=s.count&&s.total!==null?number(s.total,3):'—';
    $(`${resource}-cost`).textContent=s.cost===null?'—':money(s.cost);
    setDelta(`${resource}-delta`,summaryDifference(s,summary(offsetMonth(state.month,-1),resource)));
    $(`${resource}-coverage`).textContent=`${s.count} de ${s.expected} pontos gerais/independentes com consumo; ${s.costCount} com custo.${!s.aligned?' Datas diferentes: consumo total indisponível. Custos somados por referência da fatura.':''}${s.legacy?' Há histórico com abrangência não classificada.':''}`;
  }
  const water=summary(state.month,'water'),energy=summary(state.month,'energy');
  $('cost-value').textContent=water.cost===null&&energy.cost===null?'—':money((water.cost||0)+(energy.cost||0));
  $('cost-description').textContent='Soma dos custos informados nos pontos gerais e independentes';
  $('sites-value').textContent=state.locations.filter(l=>l.active).length;
  $('sites-description').textContent=`${state.points.filter(p=>p.active).length} pontos ativos nesta organização`;
  renderChart();renderAlerts();renderRecent();renderDistribution();renderReconciliation();
}
function renderAlerts(){
  const alerts=state.readings.filter(r=>r.period_date===monthDate(state.month)).map(r=>({r,delta:difference(r,state.readings.find(p=>p.point_id===r.point_id&&p.period_date===monthDate(offsetMonth(state.month,-1))))})).filter(a=>a.delta!==null&&Math.abs(a.delta)>=20).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
  $('alerts-list').innerHTML=alerts.length?alerts.slice(0,5).map(({r,delta})=>`<div class="alert ${delta<0?'down':''}"><strong>${delta>0?'↑ Aumento':'↓ Redução'} de ${number(Math.abs(delta),1)}% · ${resourceName(r.resource)}</strong><p>${escapeHtml(pointById(r.point_id)?.name||'Ponto')} · ${r.period_start?'datas comparáveis':'comparação por referência mensal'}</p></div>`).join(''):empty('Nenhuma variação de ±20% em períodos comparáveis. Confira se existem registros no mês anterior.');
}
function renderDistribution(){
  const records=state.readings.filter(r=>r.period_date===monthDate(state.month));
  $('point-distribution').innerHTML=records.length?`<div class="table-scroller"><table class="data-table"><thead><tr><th>Local / ponto</th><th>Abrangência</th><th>Consumo</th><th>Custo</th><th>Variação</th></tr></thead><tbody>${records.map(r=>{
    const p=pointById(r.point_id),prior=state.readings.find(x=>x.point_id===r.point_id&&x.period_date===monthDate(offsetMonth(state.month,-1))),delta=difference(r,prior);
    return `<tr><td>${escapeHtml(state.locations.find(l=>l.id===r.location_id)?.name)}<br><b>${escapeHtml(p?.name)}</b></td><td>${escapeHtml(scopes[p?.scope]||'Histórico')} ${p?.parent_point_id?'· incluído no geral':''}</td><td>${number(Number(r.consumption),3)} ${resourceUnit(r.resource)}</td><td>${r.cost_brl===null?'—':money(Number(r.cost_brl))}</td><td>${delta===null?'Sem comparação':`${delta>0?'+':''}${number(delta,1)}%`}</td></tr>`;
  }).join('')}</tbody></table></div>`:empty('Cadastre pontos de consumo e registre o primeiro período para visualizar a distribuição.');
}
function renderReconciliation(){
  const generals=state.points.filter(p=>p.scope==='total'&&p.resource==='water');
  $('condominium-analysis').hidden=state.org.kind!=='condominio'||!generals.length;
  if($('condominium-analysis').hidden)return;
  $('reconciliation').innerHTML=generals.map(p=>{
    const result=reconcile(state.readings,state.points,p.id,state.month);
    const history=Array.from({length:6},(_,i)=>offsetMonth(state.month,i-5)).map(month=>({month,result:reconcile(state.readings,state.points,p.id,month)}));
    return `<article class="reconciliation-card"><h3>${escapeHtml(p.name)}</h3><p>${result.available?`Geral: <b>${number(result.total,3)} m³</b> · Individuais: <b>${number(result.individualTotal,3)} m³</b> · Diferença: <b>${number(result.difference,3)} m³</b>`:escapeHtml(result.reason)}</p><p class="helper">${result.count||0} de ${result.expected||0} pontos individuais com registros.${!result.available&&result.individualTotal!==null&&result.individualTotal!==undefined?` Soma disponível (parcial): ${number(result.individualTotal,3)} m³.`:''}</p><div class="difference-history">${history.map(({month,result:r})=>`<span>${escapeHtml(displayMonth(month))}<b>${r.available?`${number(r.difference,3)} m³`:'Indisponível'}</b></span>`).join('')}</div></article>`;
  }).join('');
}
function tableHtml(records,buttons=false){
  return `<div class="table-scroller"><table class="data-table"><thead><tr><th>Local / ponto</th><th>Recurso</th><th>Referência / leitura</th><th>Consumo</th><th>Fatura</th>${buttons&&canWrite()?'<th>Ações</th>':''}</tr></thead><tbody>${records.map(r=>{
    const p=pointById(r.point_id);
    return `<tr><td><strong>${escapeHtml(state.locations.find(l=>l.id===r.location_id)?.name||'Local')}</strong><br>${escapeHtml(p?.name||'Histórico')}</td><td><span class="resource-pill ${r.resource}">${resourceName(r.resource)}</span><br><small>${escapeHtml(sources[r.source])}</small></td><td>${escapeHtml(displayMonth(r.period_date))}<br><small>${r.period_start?`${escapeHtml(r.period_start)} a ${escapeHtml(r.period_end)}`:'Datas não informadas'}</small></td><td><b>${number(Number(r.consumption),3)} ${resourceUnit(r.resource)}</b></td><td>${r.cost_brl===null?'Valor não informado':money(Number(r.cost_brl))}<br>${r.attachment_path?`<button class="mini-btn bill-link bill-download" type="button" data-download-bill="${escapeHtml(r.id)}"><span>PDF ↓</span><span class="bill-filename">${escapeHtml(r.attachment_name||'Documento PDF')}</span></button>`:'<span class="bill-empty">Sem PDF</span>'}</td>${buttons&&canWrite()?`<td><div class="row-actions"><button class="mini-btn" type="button" data-edit-reading="${r.id}">Editar</button><button class="mini-btn danger" type="button" data-delete-reading="${r.id}">Excluir</button></div></td>`:''}</tr>`;
  }).join('')}</tbody></table></div>`;
}
function renderRecent(){
  $('recent-readings').innerHTML=state.readings.length?tableHtml([...state.readings].sort((a,b)=>b.period_date.localeCompare(a.period_date)||b.created_at.localeCompare(a.created_at)).slice(0,5)):empty('Sem lançamentos. Cadastre um local, um ponto e registre seu primeiro consumo.');
}
function populateFilters(){
  for(const [id,items,label] of [['readings-location',state.locations,'Todos os locais'],['readings-point',state.points,'Todos os pontos']]){
    const selected=$(id).value;
    $(id).innerHTML=optionsHtml([{value:'all',label},...items.map(x=>({value:x.id,label:x.name}))],selected);
  }
}
function filteredReadings(){
  return state.readings.filter(r=>($('readings-resource').value==='all'||r.resource===$('readings-resource').value)&&($('readings-location').value==='all'||r.location_id===$('readings-location').value)&&($('readings-point').value==='all'||r.point_id===$('readings-point').value)&&(!$('readings-month').value||r.period_date===monthDate($('readings-month').value))&&($('readings-pdf').value==='all'||Boolean(r.attachment_path)===($('readings-pdf').value==='yes'))).sort((a,b)=>b.period_date.localeCompare(a.period_date));
}
function renderReadings(){const rows=filteredReadings();$('readings-table').innerHTML=rows.length?tableHtml(rows,true):empty('Nenhum lançamento nos filtros atuais.');}
function renderLocations(){
  $('locations-grid').innerHTML=state.locations.length?state.locations.map(l=>`<article class="location-card"><div class="location-icon">⌂</div><h3>${escapeHtml(l.name)} ${l.active?'':'· Arquivado'}</h3><p>${escapeHtml(l.description||locationTypes[l.location_type])}</p><div class="location-detail"><span>${escapeHtml(locationTypes[l.location_type])}</span><span>${state.points.filter(p=>p.location_id===l.id&&p.active).length} pontos ativos</span></div>${canWrite()?`<div class="row-actions"><button class="mini-btn" data-edit-location="${l.id}" type="button">Editar</button>${l.active?`<button class="mini-btn" data-quick-point="${l.id}" type="button">＋ Ponto</button>`:''}<button class="mini-btn" data-archive-location="${l.id}" type="button">${l.active?'Arquivar':'Reativar'}</button></div>`:''}</article>`).join(''):empty('Cadastre o primeiro local da organização. Em condomínios, ele pode ser o condomínio inteiro, bloco, apartamento ou área comum.');
}
function renderPoints(){
  $('points-grid').innerHTML=state.points.length?state.points.map(p=>{
    const meters=state.meters.filter(m=>m.point_id===p.id).sort((a,b)=>b.installed_on.localeCompare(a.installed_on));
    return `<article class="location-card"><span class="resource-pill ${p.resource}">${resourceName(p.resource)}</span><h3>${escapeHtml(p.name)} ${p.active?'':'· Arquivado'}</h3><p>${escapeHtml(state.locations.find(l=>l.id===p.location_id)?.name)}<br>${escapeHtml(scopes[p.scope])} · ${escapeHtml(measurements[p.measurement_mode])}${p.parent_point_id?`<br>Incluído em: ${escapeHtml(pointById(p.parent_point_id)?.name)}`:''}${p.is_legacy?'<br>Histórico migrado; abrangência original não informada.':''}</p><div class="meter-list">${meters.map(m=>`<div><b>${escapeHtml(m.identifier)}</b><small>${m.installed_on} → ${m.retired_on||'Em uso'}</small>${canWrite()&&!m.retired_on?`<button class="mini-btn" data-retire-meter="${m.id}" type="button">Retirar</button>`:''}</div>`).join('')||'<small>Nenhum medidor cadastrado. A fatura pode ser a única fonte.</small>'}</div>${canWrite()?`<div class="row-actions"><button class="mini-btn" data-edit-point="${p.id}" type="button">Editar</button>${p.active?`<button class="mini-btn" data-quick-reading="${p.id}" type="button">Lançar consumo</button><button class="mini-btn" data-new-meter="${p.id}" type="button">＋ Medidor</button>`:''}<button class="mini-btn" data-archive-point="${p.id}" type="button">${p.active?'Arquivar':'Reativar'}</button></div>`:''}</article>`;
  }).join(''):empty('Cadastre um ponto de água ou energia em um local. Use “Geral / coletivo” para a conta que inclui outros pontos.');
}
function syncOrgMode(kindId,fieldId){$(fieldId).hidden=$(kindId).value!=='condominio';}
function renderSettings(){
  $('org-name-edit').value=state.org.name;
  $('org-kind-edit').innerHTML=enumOptions(kinds,state.org.kind);
  $('org-mode-edit').innerHTML=enumOptions(modes,state.org.metering_mode);
  syncOrgMode('org-kind-edit','org-mode-edit-field');
  for(const el of $('org-rename-form').querySelectorAll('input,select,button'))el.disabled=!isOwner();
  $('org-rename-form').querySelector('button').textContent='Salvar organização';
  $('profile-name').value=state.profile?.full_name||state.user.user_metadata?.name||'';
}

function readingFields(r,defaults={}){
  const p=pointById(r?.point_id||defaults.point_id)||state.points.find(p=>p.active&&state.locations.find(l=>l.id===p.location_id)?.active);
  if(!p)throw Error('Cadastre um ponto de consumo ativo antes do lançamento.');
  const locId=r?.location_id||p.location_id;
  const invoice=state.invoices.find(i=>i.reading_id===r?.id);
  return field('field-org','Organização',input('field-org',state.org.name,'disabled'))+
    field('field-location','Local / unidade *',select('field-location',optionsHtml(state.locations.filter(l=>l.active||l.id===locId).map(l=>({value:l.id,label:l.name})),locId),r?'disabled':''))+
    field('field-point','Ponto de consumo *',select('field-point',optionsHtml(state.points.filter(x=>x.location_id===locId&&(x.active||x.id===r?.point_id)).map(x=>({value:x.id,label:`${x.name} · ${resourceName(x.resource)}`})),p.id),r?'disabled':''))+
    `<div class="form-row">${field('field-resource-label','Recurso / unidade',input('field-resource-label',`${resourceName(p.resource)} (${resourceUnit(p.resource)})`,'disabled'))}${field('field-meter','Medidor (opcional)',select('field-meter',''))}</div>`+
    `<div class="form-row">${field('field-start','Início da leitura',input('field-start',r?.period_start,'type="date"'))}${field('field-end','Fim da leitura',input('field-end',r?.period_end,'type="date"'))}</div>`+
    '<p class="helper">Informe consumo do período, não o número acumulado no mostrador. Datas são necessárias para vincular um medidor e comparar geral com individuais.</p>'+
    `<div class="form-row">${field('field-month','Mês de referência *',input('field-month',r?.period_date.slice(0,7)||defaults.month||state.month,'type="month" required'))}${field('field-consumption','Consumo medido *',input('field-consumption',r?.consumption,'type="number" step="0.001" min="0" max="999999999" required'))}</div>`+
    field('field-source','Origem dos dados',select('field-source',enumOptions(sources,r?.source||'manual')))+
    `<div id="coverage-field"><label class="check-label"><input type="checkbox" id="field-coverage" ${r?.coverage_confirmed?'checked':''}/> Confirmo que todos os pontos individuais deste período estão cadastrados neste geral.</label><p class="helper">Marque apenas se a cobertura incluir todas as unidades esperadas, com dados autorizados. Em medição mista ou parcial, deixe desmarcado. Os IDs esperados ficam registrados neste lançamento.</p></div>`+
    `<label class="check-label"><input id="field-has-invoice" type="checkbox" ${r?r.has_invoice?'checked':'':p.measurement_mode==='bill'?'checked':''}/> Vincular fatura da concessionária</label>`+
    `<section id="invoice-fields" class="invoice-fields"><h3>Fatura vinculada</h3><p class="helper">Uma fatura para este ponto e mês de referência. Valor e documento são opcionais.</p>`+
    field('field-utility','Concessionária',input('field-utility',invoice?.utility_name??p.utility_name,'maxlength="120"'))+
    field('field-installation','Identificador da instalação / conta',input('field-installation',invoice?.installation_id??p.installation_id,'maxlength="100"'))+
    field('field-cost','Valor da fatura (R$)',input('field-cost',r?.cost_brl,'type="number" step="0.01" min="0" max="999999999"'))+
    field('field-bill-pdf','Fatura em PDF (opcional)',input('field-bill-pdf','','type="file" accept=".pdf,application/pdf" class="bill-file-input"'),'<span id="bill-file-status">PDF privado de até 10 MB. Preencha e revise os valores manualmente.</span>')+
    (r?.attachment_path?`<div class="bill-existing"><span>${escapeHtml(r.attachment_name||'Documento PDF')}</span><button class="mini-btn bill-link" data-download-bill="${r.id}" type="button">Baixar PDF</button></div><label class="check-label"><input id="field-remove-bill" type="checkbox"/> Remover PDF ao salvar</label>`:'')+'</section>'+
    field('field-notes','Observações',`<textarea id="field-notes" maxlength="500">${escapeHtml(r?.notes||'')}</textarea>`);
}
function updateReadingPoint(keepMeter=false){
  const p=pointById($('field-point').value);if(!p)return;
  const previous=keepMeter?state.readings.find(r=>r.id===state.modal?.id)?.meter_id:null;
  $('field-resource-label').value=`${resourceName(p.resource)} (${resourceUnit(p.resource)})`;
  $('field-meter').innerHTML=optionsHtml([{value:'',label:'Sem medidor / somente consumo'},...state.meters.filter(m=>m.point_id===p.id).map(m=>({value:m.id,label:`${m.identifier}${m.retired_on?' · retirado':''}`}))],previous||'');
  $('coverage-field').hidden=p.scope!=='total';
  if(p.scope!=='total')$('field-coverage').checked=false;
  if(!state.modal.id){$('field-utility').value=p.utility_name;$('field-installation').value=p.installation_id;}
}
function openModal(type,id,defaults={}){
  if(state.busy)return;
  if(type!=='org'&&!canWrite()){notify('Sua conta tem acesso somente de leitura.',true);return;}
  if(type==='org'&&!state.user)return;
  const r=type==='reading'?state.readings.find(x=>x.id===id):null;
  const loc=type==='location'?state.locations.find(x=>x.id===id):null;
  const point=type==='point'?pointById(id):null;
  const meter=type==='retire-meter'?state.meters.find(m=>m.id===id):null;
  const titles={reading:'lançamento',location:'local / unidade',point:'ponto de consumo',meter:'medidor',org:'organização','retire-meter':'retirada de medidor'};
  let html='';
  try{
    if(type==='reading')html=readingFields(r,defaults);
    else if(type==='location')html=field('field-name','Nome do local *',input('field-name',loc?.name,'required minlength="2" maxlength="100"'))+
      field('field-location-type','Tipo do local',select('field-location-type',enumOptions(locationTypes,loc?.location_type||'site')))+
      field('field-description','Descrição',`<textarea id="field-description" maxlength="300">${escapeHtml(loc?.description||'')}</textarea>`);
    else if(type==='point'){
      if(!state.locations.some(l=>l.active))throw Error('Cadastre um local ativo antes do ponto de consumo.');
      const locked=point&&(state.readings.some(r=>r.point_id===point.id)||state.points.some(p=>p.parent_point_id===point.id));
      html=field('field-name','Nome do ponto *',input('field-name',point?.name,'required minlength="2" maxlength="100"'))+
        field('field-location','Local / unidade *',select('field-location',optionsHtml(state.locations.filter(l=>l.active||l.id===point?.location_id).map(l=>({value:l.id,label:l.name})),point?.location_id||defaults.location_id),locked?'disabled':''))+
        field('field-resource','Recurso',select('field-resource',enumOptions({water:'Água (m³)',energy:'Energia (kWh)'},point?.resource||'water'),locked?'disabled':''))+
        field('field-scope','Abrangência',select('field-scope',enumOptions(scopes,point?.scope||'independent'),locked?'disabled':''))+
        field('field-parent','Incluído em um ponto geral?',select('field-parent','',locked?'disabled':''),'Vincule apenas se o consumo deste ponto já estiver incluído no geral. Não vincule contas independentes.')+
        field('field-measurement','Como acompanha o consumo?',select('field-measurement',enumOptions(measurements,point?.measurement_mode||'bill')))+
        field('field-utility','Concessionária padrão',input('field-utility',point?.utility_name,'maxlength="120"'))+
        field('field-installation','Instalação / conta padrão',input('field-installation',point?.installation_id,'maxlength="100"'))+
        (locked?'<p class="helper">Este ponto possui histórico ou subpontos. Para mudar sua estrutura, arquive-o e crie outro. Nome e dados da concessionária continuam editáveis.</p>':'');
    }else if(type==='meter'){
      const p=pointById(defaults.point_id);if(!p)throw Error('Ponto não encontrado.');
      html=`<p>${escapeHtml(p.name)} · ${resourceName(p.resource)}</p>`+field('field-identifier','Identificador do medidor *',input('field-identifier','','required maxlength="100"'))+
        field('field-installed','Data de instalação *',input('field-installed','','type="date" required'),'Para substituir: retire o anterior e instale o novo no dia seguinte. O histórico permanece ligado ao ponto.');
    }else if(type==='retire-meter'){
      if(!meter)throw Error('Medidor não encontrado.');
      html=`<p>Retirada de ${escapeHtml(meter.identifier)}. Seus lançamentos serão preservados.</p>`+field('field-retired','Último dia de uso *',input('field-retired','','type="date" required'));
    }else if(type==='org')html=field('field-name','Nome da organização *',input('field-name','','required minlength="2" maxlength="100"'))+
      field('field-org-kind','Tipo da organização',select('field-org-kind',enumOptions(kinds,'outro')))+`<div id="field-org-mode-wrapper">${field('field-org-mode','Medição de água no condomínio',select('field-org-mode',enumOptions(modes,'not_informed')))}</div>`;
    else throw Error('Formulário desconhecido.');
  }catch(err){notify(err.message,true);if(type==='reading')showView('points');return;}
  state.modal={type,id,defaults};
  $('modal-kicker').textContent=id?'EDITAR REGISTRO':'NOVO REGISTRO';
  $('modal-title').textContent=`${id?'Editar':'Cadastrar'} ${titles[type]}`;
  $('modal-submit').textContent=id?'Salvar alterações':'Criar';$('modal-save-next').hidden=type!=='reading';
  $('modal-fields').innerHTML=html;
  if(type==='reading'){
    updateReadingPoint(true);
    const invoiceToggle=()=>{$('invoice-fields').hidden=!$('field-has-invoice').checked;};invoiceToggle();
    $('field-has-invoice').addEventListener('change',invoiceToggle);
    $('field-location').addEventListener('change',()=>{
      $('field-point').innerHTML=optionsHtml(state.points.filter(p=>p.active&&p.location_id===$('field-location').value).map(p=>({value:p.id,label:p.name})),null);
      if(!$('field-point').value){$('field-resource-label').value='Sem ponto ativo neste local';$('field-meter').innerHTML='';$('coverage-field').hidden=true;}
      else updateReadingPoint();
    });
    $('field-point').addEventListener('change',()=>updateReadingPoint());
    $('field-bill-pdf').addEventListener('change',e=>{
      const file=e.target.files?.[0];$('bill-file-status').textContent=file?`${file.name} · ${(file.size/1024/1024).toFixed(2)} MB`:'PDF privado de até 10 MB.';
      if(file&&$('field-remove-bill'))$('field-remove-bill').checked=false;
    });
  }
  if(type==='point'){
    const updateParent=()=>{
      const allowed=['individual','common'].includes($('field-scope').value);
      $('field-parent').innerHTML=optionsHtml([{value:'',label:'Não incluído em outro ponto'},...state.points.filter(p=>p.id!==id&&p.active&&p.scope==='total'&&!p.parent_point_id&&p.resource===$('field-resource').value).map(p=>({value:p.id,label:p.name}))],point?.parent_point_id||'');
      $('field-parent').closest('.field').hidden=!allowed;
      if(!allowed)$('field-parent').value='';
    };
    updateParent();$('field-resource').addEventListener('change',updateParent);$('field-scope').addEventListener('change',updateParent);
  }
  if(type==='org'){
    const toggle=()=>syncOrgMode('field-org-kind','field-org-mode-wrapper');toggle();$('field-org-kind').addEventListener('change',toggle);
  }
  $('modal-overlay').hidden=false;$('modal-fields').querySelector('input:not(:disabled),select:not(:disabled)')?.focus();
  if(type==='reading'&&defaults.month)$('field-consumption').focus();
}
function closeModal(force=false){if(state.busy&&force!==true)return;$('modal-overlay').hidden=true;state.modal=null;}
let disabledBefore=[];
function setBusy(busy){
  state.busy=busy;
  if(busy){
    disabledBefore=[...document.querySelectorAll('#modal-form input,#modal-form select,#modal-form textarea,#modal-form button,#modal-close,#org-select')].map(el=>[el,el.disabled]);
    for(const [el] of disabledBefore)el.disabled=true;
  }else{for(const [el,disabled] of disabledBefore)el.disabled=disabled;disabledBefore=[];}
}
async function uploadBillPdf(file,readingId,orgId){
  const {data:path,error:reservationError}=await db.rpc('fc_reserve_pdf',{org_id:orgId,reading_id:readingId,object_id:crypto.randomUUID()});
  if(reservationError)throw reservationError;
  const {error}=await db.storage.from(BILL_BUCKET).upload(path,file,{contentType:'application/pdf',upsert:false,cacheControl:'3600'});
  if(error)throw Error(`Não foi possível enviar o PDF: ${printError(error)}. O registro ainda não foi salvo; tente novamente.`);
  return path;
}
async function cleanupPath(path){
  try{
  // Em erro de rede, a gravação pode ter sido concluída no servidor. Conferir antes de remover.
  const linked=await db.from('readings').select('id').eq('attachment_path',path).limit(1);
  if(linked.error)return false;
  if(!linked.data.length){
    const {error}=await db.storage.from(BILL_BUCKET).remove([path]);if(error)return false;
  }
  const {error}=await db.from('pdf_cleanup_queue').delete().eq('path',path);return !error;
  }catch(error){console.warn('Limpeza de PDF adiada:',error);return false;}
}
async function cleanupPending(){
  if(!canWrite())return;
  try{
    const {data,error}=await db.rpc('fc_pending_pdf_cleanup',{org_id:state.org.id});
    if(error)throw error;
    for(const item of data||[])await cleanupPath(item.path);
  }catch(error){console.warn('Limpeza de PDFs pendente:',error);}
}
async function saveModal(event){
  event.preventDefault();if(!state.modal||state.busy)return;
  if(state.modal.type!=='org'&&!canWrite()){notify('Acesso somente de leitura.',true);return;}
  const {type,id,defaults}=state.modal,orgId=state.org.id;
  const saveNext=type==='reading'&&event.submitter?.id==='modal-save-next';
  let uploaded=null,saved=false,next=null,createdOrg=null;
  try{
    // Capturar e validar antes de qualquer operação assíncrona.
    let payload,file,previous;
    if(type==='reading'){
      const p=pointById($('field-point').value);if(!p)throw Error('Selecione um ponto de consumo.');
      previous=state.readings.find(r=>r.id===id);
      const hasInvoice=$('field-has-invoice').checked,cost=$('field-cost').value.trim();
      file=hasInvoice?$('field-bill-pdf').files?.[0]:null;
      const remove=!hasInvoice||$('field-remove-bill')?.checked;
      if(!$('field-consumption').value.trim())throw Error('Informe o consumo medido.');
      payload={id:id||crypto.randomUUID(),operation:id?'update':'insert',organization_id:orgId,point_id:p.id,location_id:p.location_id,resource:p.resource,
        period_date:monthDate($('field-month').value),period_start:$('field-start').value||null,period_end:$('field-end').value||null,
        consumption:Number($('field-consumption').value),meter_id:$('field-meter').value||null,
        source:$('field-source').value,has_invoice:hasInvoice,cost_brl:hasInvoice&&cost!==''?Number(cost):null,
        utility_name:hasInvoice?$('field-utility').value.trim():'',installation_id:hasInvoice?$('field-installation').value.trim():'',
        coverage_confirmed:$('field-coverage').checked,notes:$('field-notes').value.trim(),
        attachment_path:remove?null:previous?.attachment_path||null,attachment_name:remove?null:previous?.attachment_name||null};
      validateMeasurement(payload,p,state.meters);
      if(state.readings.some(r=>r.id!==id&&r.point_id===p.id&&r.period_date===payload.period_date))throw Error('Já existe um lançamento deste ponto no mês informado. Abra a edição para corrigir.');
    }else if(type==='location')payload={organization_id:orgId,name:$('field-name').value.trim(),location_type:$('field-location-type').value,description:$('field-description').value.trim(),kind:state.org.kind};
    else if(type==='point')payload={organization_id:orgId,name:$('field-name').value.trim(),location_id:$('field-location').value,resource:$('field-resource').value,
      scope:$('field-scope').value,parent_point_id:$('field-parent').value||null,measurement_mode:$('field-measurement').value,utility_name:$('field-utility').value.trim(),installation_id:$('field-installation').value.trim()};
    else if(type==='meter')payload={organization_id:orgId,point_id:defaults.point_id,identifier:$('field-identifier').value.trim(),installed_on:$('field-installed').value};
    else if(type==='retire-meter')payload={retired_on:$('field-retired').value};
    else if(type==='org'){
      createdOrg=crypto.randomUUID();payload={id:createdOrg,name:$('field-name').value.trim(),kind:$('field-org-kind').value,metering_mode:$('field-org-kind').value==='condominio'?$('field-org-mode').value:'not_informed',created_by:state.user.id};
    }
    setBusy(true);
    let result;
    if(type==='reading'){
      await validateBillPdf(file);
      if(file){$('modal-submit').textContent='Enviando PDF...';uploaded=await uploadBillPdf(file,payload.id,orgId);payload.attachment_path=uploaded;payload.attachment_name=file.name.slice(0,180);}
      $('modal-submit').textContent='Salvando...';
      result=await db.rpc('fc_save_measurement',{payload});
    }else{
      const table=({location:'locations',point:'consumption_points',meter:'meters','retire-meter':'meters',org:'organizations'})[type];
      result=id?await db.from(table).update(payload).eq('id',id).eq('organization_id',orgId).select('id'):await db.from(table).insert(payload);
      if(id&&!result.error&&!result.data?.length)throw Error('Registro não encontrado ou acesso negado.');
    }
    if(result.error)throw result.error;
    saved=true;
    closeModal(true);notify(id?'Alterações salvas.':'Registro criado.');
    if(uploaded)await cleanupPath(uploaded);
    if(previous?.attachment_path&&previous.attachment_path!==payload.attachment_path)await cleanupPath(previous.attachment_path);
    try{
      if(createdOrg)await loadOrganizations(createdOrg);else await loadData();
      if(saveNext)next={point_id:payload.point_id,month:offsetMonth(payload.period_date.slice(0,7),1)};
    }catch(error){notify(`Registro salvo, mas a atualização do painel falhou: ${printError(error)}. Recarregue a página.`,true);}
  }catch(error){
    // Em falha incerta de transporte, aguardar a fila: o RPC pode ainda estar em execução.
    if(uploaded&&!saved&&error.code&&error.code!=='PGRST000'&&!/fetch|network/i.test(error.message||''))await cleanupPath(uploaded);
    notify(error.code==='23505'?'Já existe um lançamento deste ponto no mês informado.':printError(error),true);
  }finally{setBusy(false);$('modal-submit').textContent=id?'Salvar alterações':'Criar';}
  if(next){
    const existing=state.readings.find(r=>r.point_id===next.point_id&&r.period_date===monthDate(next.month));
    if(existing)notify('O próximo mês já existe. Revise o lançamento na edição.');
    openModal('reading',existing?.id,next);
  }
}
async function archiveItem(table,id){
  if(!canWrite()||state.busy)return;
  const item=(table==='locations'?state.locations:state.points).find(x=>x.id===id);if(!item)return;
  if(!window.confirm(`${item.active?'Arquivar':'Reativar'} “${item.name}”? O histórico será preservado.`))return;
  try{
    const {data,error}=await db.from(table).update({active:!item.active}).eq('id',id).eq('organization_id',state.org.id).select('id');
    if(error)throw error;if(!data?.length)throw Error('Acesso negado.');
    await loadData();notify('Cadastro atualizado; histórico preservado.');
  }catch(error){notify(printError(error),true);}
}
async function deleteReading(id){
  if(!canWrite()||state.busy||!window.confirm('Excluir este lançamento e sua fatura? Esta ação não pode ser desfeita.'))return;
  const r=state.readings.find(r=>r.id===id);
  try{
    const {data,error}=await db.from('readings').delete().eq('id',id).eq('organization_id',state.org.id).select('id');
    if(error)throw error;if(!data?.length)throw Error('Registro não encontrado ou acesso negado.');
    if(r?.attachment_path&&!await cleanupPath(r.attachment_path))notify('Lançamento excluído. A limpeza do PDF ficou pendente e será tentada novamente.',true);
    await loadData();notify('Lançamento e fatura excluídos.');
  }catch(error){notify(printError(error),true);}
}
async function createOrg(event){
  event.preventDefault();const btn=event.currentTarget.querySelector('button');btn.disabled=true;
  try{
    const kind=$('first-org-kind').value,name=$('first-org-name').value.trim();if(name.length<2)throw Error('Informe um nome com pelo menos dois caracteres.');
    const id=crypto.randomUUID(),{error}=await db.from('organizations').insert({id,name,kind,metering_mode:kind==='condominio'?$('first-org-mode').value:'not_informed',created_by:state.user.id});
    if(error)throw error;
    await loadOrganizations(id);notify('Organização criada. Cadastre um local e depois seu ponto de consumo.');showView('locations');
  }catch(error){notify(printError(error),true);}finally{btn.disabled=false;}
}
function exportCsv(){
  const rows=filteredReadings();if(!rows.length){notify('Não há registros nos filtros atuais.',true);return;}
  const header=['Organização','Local','Ponto','Abrangência','Incluído no geral','Recurso','Referência','Início da leitura','Fim da leitura','Consumo','Unidade','Custo (BRL)','Origem','Medidor','Concessionária','Instalação','Observações','PDF anexado'];
  const data=rows.map(r=>{const p=pointById(r.point_id),invoice=state.invoices.find(i=>i.reading_id===r.id);return [state.org.name,state.locations.find(l=>l.id===r.location_id)?.name,p?.name,scopes[p?.scope],pointById(p?.parent_point_id)?.name,resourceName(r.resource),r.period_date,r.period_start,r.period_end,r.consumption,resourceUnit(r.resource),r.cost_brl,sources[r.source],state.meters.find(m=>m.id===r.meter_id)?.identifier,invoice?.utility_name,invoice?.installation_id,r.notes,r.attachment_path?'Sim':'Não'];});
  const csv='\ufeff'+[header,...data].map(cols=>cols.map(csvCell).join(';')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'}));
  const a=document.createElement('a');a.href=url;a.download=`fluxoclaro-${state.month}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  notify('CSV exportado. Os caminhos privados dos documentos não são incluídos.');
}
function setupEvents(){
  for(const el of document.querySelectorAll('[data-model-v2]'))el.hidden=false;
  $('first-org-kind').innerHTML=enumOptions(kinds,'outro');$('first-org-mode').innerHTML=enumOptions(modes,'not_informed');
  syncOrgMode('first-org-kind','first-org-mode-field');
  $('first-org-kind').addEventListener('change',()=>syncOrgMode('first-org-kind','first-org-mode-field'));
  $('org-kind-edit').addEventListener('change',()=>syncOrgMode('org-kind-edit','org-mode-edit-field'));
  document.querySelectorAll('[data-view]').forEach(btn=>btn.addEventListener('click',()=>showView(btn.dataset.view)));
  $('all-readings-link').addEventListener('click',()=>showView('readings'));
  $('overview-month').addEventListener('change',e=>{if(e.target.value){state.month=e.target.value;renderOverview();}});
  document.querySelectorAll('[data-chart]').forEach(btn=>btn.addEventListener('click',()=>{state.chart=btn.dataset.chart;renderChart();}));
  for(const id of ['readings-resource','readings-location','readings-month','readings-point','readings-pdf'])$(id).addEventListener('change',renderReadings);
  $('clear-reading-filters').addEventListener('click',()=>{for(const id of ['readings-resource','readings-location','readings-point','readings-pdf'])$(id).value='all';$('readings-month').value='';renderReadings();});
  $('export-csv').addEventListener('click',exportCsv);
  for(const id of ['top-new-reading','new-reading'])$(id).addEventListener('click',()=>openModal('reading'));
  $('new-location').addEventListener('click',()=>openModal('location'));
  $('new-point').addEventListener('click',()=>openModal('point'));
  $('new-org-link').addEventListener('click',()=>openModal('org'));
  $('org-select').addEventListener('change',async e=>{
    if(state.busy)return;closeModal(true);state.org=selectOrg(e.target.value);storageSet('fluxoclaro_org',state.org.id);$('org-title').textContent=state.org.name;
    // Remover imediatamente dados da organização anterior, mesmo se a rede falhar.
    state.locations=[];state.points=[];state.readings=[];state.invoices=[];state.meters=[];
    loading(true,'Carregando organização...');
    try{await loadOrganizations(state.org.id);await cleanupPending();}catch(error){notify(printError(error),true);renderCurrentView();loading(false);}
  });
  $('modal-form').addEventListener('submit',saveModal);
  $('modal-close').addEventListener('click',()=>closeModal());$('modal-cancel').addEventListener('click',()=>closeModal());
  $('modal-overlay').addEventListener('click',e=>{if(e.target===$('modal-overlay'))closeModal();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal();});
  document.body.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b||state.busy)return;
    const d=b.dataset;
    if(d.downloadBill)downloadBill(d.downloadBill);
    else if(d.editReading)openModal('reading',d.editReading);
    else if(d.deleteReading)deleteReading(d.deleteReading);
    else if(d.editLocation)openModal('location',d.editLocation);
    else if(d.editPoint)openModal('point',d.editPoint);
    else if(d.quickPoint)openModal('point',undefined,{location_id:d.quickPoint});
    else if(d.quickReading)openModal('reading',undefined,{point_id:d.quickReading});
    else if(d.newMeter)openModal('meter',undefined,{point_id:d.newMeter});
    else if(d.retireMeter)openModal('retire-meter',d.retireMeter);
    else if(d.archiveLocation)archiveItem('locations',d.archiveLocation);
    else if(d.archivePoint)archiveItem('consumption_points',d.archivePoint);
  });
  $('onboard-form').addEventListener('submit',createOrg);
  const logout=async()=>{await db.auth.signOut();location.replace('index.html');};
  $('logout').addEventListener('click',logout);$('onboard-signout').addEventListener('click',logout);
  $('mobile-menu').addEventListener('click',()=>{$('sidebar').classList.add('open');$('mobile-shade').hidden=false;});$('mobile-shade').addEventListener('click',closeMobile);
  $('org-rename-form').addEventListener('submit',async e=>{
    e.preventDefault();if(!isOwner())return;
    const btn=e.currentTarget.querySelector('button');btn.disabled=true;
    try{
      const kind=$('org-kind-edit').value;
      const {data,error}=await db.from('organizations').update({name:$('org-name-edit').value.trim(),kind,metering_mode:kind==='condominio'?$('org-mode-edit').value:'not_informed'}).eq('id',state.org.id).select('id');
      if(error)throw error;if(!data?.length)throw Error('Acesso negado.');
      await loadOrganizations(state.org.id);notify('Organização atualizada.');
    }catch(error){notify(printError(error),true);}finally{btn.disabled=!isOwner();}
  });
  $('profile-form').addEventListener('submit',async e=>{
    e.preventDefault();const btn=e.currentTarget.querySelector('button');btn.disabled=true;
    try{
      const full_name=$('profile-name').value.trim();if(!full_name)throw Error('Informe seu nome.');
      const {error}=await db.from('profiles').update({full_name}).eq('id',state.user.id);if(error)throw error;
      state.profile={...state.profile,full_name};$('user-name').textContent=full_name;$('user-avatar').textContent=full_name[0].toUpperCase();notify('Perfil atualizado.');
    }catch(error){notify(printError(error),true);}finally{btn.disabled=false;}
  });
}
async function boot(){
  $('overview-month').value=state.month;
  try{
    if(!await requireSession())return;
    setupEvents();await loadOrganizations();await cleanupPending();
  }catch(error){loading(false);notify(`Falha ao carregar dados: ${printError(error)}. Confira a migração modelo_consumo_v2 e atualize a página.`,true);}
}
boot();
