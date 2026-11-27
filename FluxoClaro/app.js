import { db, isConfigured, printError } from './supabase-client.js';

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
const state = { user:null, profile:null, orgs:[], org:null, memberships:[], locations:[], readings:[], view:'overview', chart:'water', month:currentMonth(), modal:null, busy:false };

function notify(text, error=false) {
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

async function loadOrganizations(preferId) {
  const {data:members,error:memberErr}=await db.from('organization_members').select('organization_id,role');
  if(memberErr) throw memberErr;
  state.memberships=members||[];
  if(!state.memberships.length){state.orgs=[];state.org=null;showOnboard();return;}
  const ids=state.memberships.map(m=>m.organization_id);
  const {data:orgs,error:orgErr}=await db.from('organizations').select('id,name,created_at').in('id',ids).order('name');
  if(orgErr) throw orgErr;
  state.orgs=orgs||[];
  state.org=selectOrg(preferId || storageGet('fluxoclaro_org'));
  if(!state.org){showOnboard();return;}
  storageSet('fluxoclaro_org',state.org.id);
  $('org-select').innerHTML=optionsHtml(state.orgs.map(o=>({value:o.id,label:o.name})),state.org.id);
  $('org-name-edit').value=state.org.name;
  $('org-title').textContent=state.org.name;
  $('role-name').textContent=({owner:'Proprietário',admin:'Administrador',viewer:'Visualização'})[state.memberships.find(m=>m.organization_id===state.org.id)?.role]||'Membro';
  $('onboard').hidden=true;
  $('app-shell').hidden=false;
  await loadData();
}
function showOnboard(){ $('app-shell').hidden=true;$('onboard').hidden=false;loading(false);$('first-org-name').focus(); }
async function loadReadingsPaginated(orgId){
  const all=[];let index=0;
  // Por seguranca, limita a quantidade em memoria no MVP. Filtragem ocorre no cliente.
  while(index<5000){
    const {data,error}=await db.from('readings')
      .select('id,organization_id,location_id,resource,period_date,consumption,cost_brl,notes,attachment_path,attachment_name,created_at')
      .eq('organization_id',orgId).order('period_date',{ascending:false}).range(index,index+999);
    if(error) throw error;
    all.push(...(data||[]));if(!data || data.length<1000)break;index+=1000;
  }
  return all;
}
async function loadData(){
  if(!state.org)return;
  const [locRes,readings]=await Promise.all([
    db.from('locations').select('id,organization_id,name,kind,description,created_at').eq('organization_id',state.org.id).order('name'),
    loadReadingsPaginated(state.org.id)
  ]);
  if(locRes.error)throw locRes.error;
  state.locations=locRes.data||[];
  state.readings=readings;
  $('location-count').textContent=`${state.locations.length} ${state.locations.length===1?'unidade':'unidades'}`;
  $('reading-count').textContent=`${state.readings.length} ${state.readings.length===1?'lançamento':'lançamentos'}`;
  populateLocationFilter();
  renderCurrentView();
  loading(false);
}
function renderCurrentView(){
  if(state.view==='overview')renderOverview();
  if(state.view==='readings')renderReadings();
  if(state.view==='locations')renderLocations();
  if(state.view==='settings')renderSettings();
}
function showView(view){
  state.view=view;
  const names={overview:'Visão geral',readings:'Lançamentos',locations:'Unidades',settings:'Configurações'};
  for(const el of document.querySelectorAll('.view'))el.hidden=el.id!==`view-${view}`;
  for(const b of document.querySelectorAll('[data-view]'))b.classList.toggle('active',b.dataset.view===view);
  $('breadcrumb-current').textContent=names[view];
  closeMobile();
  renderCurrentView();
  window.scrollTo(0,0);
}
const dataFor=(month,resource)=>state.readings.filter(r=>r.period_date===monthDate(month)&&r.resource===resource);
function summary(month,resource){const entries=dataFor(month,resource);return {count:entries.length,total:entries.reduce((sum,r)=>sum+Number(r.consumption),0),locationIds:new Set(entries.map(r=>r.location_id))};}
function validDifference(now,prior){
  if(!now.count||!prior.count||prior.total<=0)return null;
  // Comparar apenas quando as mesmas unidades possuem lancamentos nos dois meses.
  if(now.locationIds.size!==prior.locationIds.size || [...now.locationIds].some(id=>!prior.locationIds.has(id)))return null;
  return ((now.total-prior.total)/prior.total)*100;
}
function setDelta(id,diff){
  const el=$(id);el.className='kpi-foot';
  if(diff===null){el.textContent='Sem comparação completa com o mês anterior';return;}
  if(Math.abs(diff)<.05){el.textContent='Estável em relação ao mês anterior';return;}
  el.classList.add(diff>0?'up':'down');el.textContent=`${diff>0?'↑':'↓'} ${number(Math.abs(diff),1)}% em relação ao mês anterior`;
}
function renderOverview(){
  $('overview-month').value=state.month;
  const water=summary(state.month,'water'),energy=summary(state.month,'energy');
  $('water-value').textContent=water.count?number(water.total,3):'—';
  $('energy-value').textContent=energy.count?number(energy.total,3):'—';
  setDelta('water-delta',validDifference(water,summary(offsetMonth(state.month,-1),'water')));
  setDelta('energy-delta',validDifference(energy,summary(offsetMonth(state.month,-1),'energy')));
  const present=dataFor(state.month,'water').concat(dataFor(state.month,'energy'));
  const amounts=present.filter(r=>r.cost_brl!==null);
  $('cost-value').textContent=amounts.length?money(amounts.reduce((total,r)=>total+Number(r.cost_brl),0)):'—';
  $('cost-description').textContent=amounts.length?`${amounts.length} de ${present.length} lançamentos com valor informado`:'Nenhum valor cadastrado neste mês';
  $('sites-value').textContent=number(state.locations.length,0);
  $('sites-description').textContent=state.locations.length?'Locais cadastrados na organização':'Cadastre sua primeira unidade';
  renderChart();renderAlerts();renderRecent();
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
function renderAlerts(){
  const currentMonthRecords=state.readings.filter(r=>r.period_date===monthDate(state.month));
  const prev=monthDate(offsetMonth(state.month,-1));
  const alerts=[];
  for(const r of currentMonthRecords){
    const older=state.readings.find(p=>p.location_id===r.location_id&&p.resource===r.resource&&p.period_date===prev);
    if(!older || Number(older.consumption)<=0)continue;
    const delta=(Number(r.consumption)-Number(older.consumption))/Number(older.consumption)*100;
    if(Math.abs(delta)<20)continue;
    const loc=state.locations.find(l=>l.id===r.location_id);
    alerts.push({delta,name:loc?.name||'Unidade',resource:r.resource});
  }
  alerts.sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
  if(!alerts.length){$('alerts-list').innerHTML='<div class="alert-empty"><div class="checkmark">✓</div><div><strong>Nenhuma variação relevante identificada</strong><br>Isso também pode significar que faltam registros comparáveis.</div></div>';return;}
  $('alerts-list').innerHTML=alerts.slice(0,4).map(a=>`<div class="alert ${a.delta<0?'down':''}"><strong>${a.delta>0?'↑ Aumento':'↓ Redução'} de ${number(Math.abs(a.delta),1)}% • ${resourceName(a.resource)}</strong><p>${escapeHtml(a.name)} · em comparação com o mês anterior</p></div>`).join('');
}
function tableHtml(records,buttons=false){
  const rows=records.map(r=>{
    const loc=state.locations.find(l=>l.id===r.location_id);
    const attachment=r.attachment_path
      ? `<button class="mini-btn bill-link bill-download" type="button" data-download-bill="${escapeHtml(r.id)}" title="Baixar ${escapeHtml(r.attachment_name||'Documento PDF')}"><span>PDF ↓</span><span class="bill-filename">${escapeHtml(r.attachment_name||'Documento PDF')}</span></button>`
      : '<span class="bill-empty">Sem PDF</span>';
    const actions=buttons&&canWrite()?`<td><div class="row-actions"><button class="mini-btn" type="button" data-edit-reading="${escapeHtml(r.id)}">Editar</button><button class="mini-btn danger" type="button" data-delete-reading="${escapeHtml(r.id)}">Excluir</button></div></td>`:'';
    return `<tr><td><strong>${escapeHtml(loc?.name||'Unidade removida')}</strong></td><td><span class="resource-pill ${r.resource}">${resourceName(r.resource)}</span></td><td>${escapeHtml(displayMonth(r.period_date))}</td><td><b>${number(Number(r.consumption),3)} ${resourceUnit(r.resource)}</b></td><td>${r.cost_brl===null?'—':money(Number(r.cost_brl))}</td><td>${attachment}</td>${actions}</tr>`;
  }).join('');
  return `<div class="table-scroller"><table class="data-table"><thead><tr><th>Unidade</th><th>Recurso</th><th>Período</th><th>Consumo</th><th>Custo</th><th>Fatura</th>${buttons&&canWrite()?'<th>Ações</th>':''}</tr></thead><tbody>${rows}</tbody></table></div>`;
}
function renderRecent(){
  $('recent-readings').innerHTML=state.readings.length?tableHtml([...state.readings].sort((a,b)=>b.period_date.localeCompare(a.period_date)||b.created_at.localeCompare(a.created_at)).slice(0,5)):`<div class="empty-state"><div class="empty-icon">▤</div><strong>Nenhum lançamento ainda</strong><p>Adicione sua primeira unidade e registre o consumo mensal.</p><button class="btn primary" type="button" data-quick="${state.locations.length?'reading':'location'}">${state.locations.length?'Novo lançamento':'Cadastrar unidade'}</button></div>`;
}
function populateLocationFilter(){
  const sel=$('readings-location');const old=sel.value;
  sel.innerHTML=optionsHtml([{value:'all',label:'Todas as unidades'},...state.locations.map(l=>({value:l.id,label:l.name}))],old);
}
function filteredReadings(){
  const r=$('readings-resource').value,l=$('readings-location').value,m=$('readings-month').value;
  return state.readings.filter(x=>(r==='all'||x.resource===r)&&(l==='all'||x.location_id===l)&&(!m||x.period_date===monthDate(m)));
}
function renderReadings(){
  const rows=filteredReadings();
  $('readings-table').innerHTML=rows.length?tableHtml(rows,true):`<div class="empty-state"><div class="empty-icon">▤</div><strong>Nenhum lançamento encontrado</strong><p>Verifique os filtros ou adicione um novo registro de consumo.</p>${canWrite()?'<button class="btn primary" data-quick="reading" type="button">Novo lançamento</button>':''}</div>`;
}
const kindNames={comercio:'Comércio',escritorio:'Escritório',escola:'Escola',condominio:'Condomínio',outro:'Outro'};
const kindIcons={comercio:'▤',escritorio:'▦',escola:'▧',condominio:'⌂',outro:'◇'};
function renderLocations(){
  if(!state.locations.length){$('locations-grid').innerHTML=`<div class="panel" style="grid-column:1/-1"><div class="empty-state"><div class="empty-icon">⌂</div><strong>Nenhuma unidade cadastrada</strong><p>Comece cadastrando um local de consumo.</p><button class="btn primary" data-quick="location" type="button">Cadastrar unidade</button></div></div>`;return;}
  $('locations-grid').innerHTML=state.locations.map(l=>{
    const count=state.readings.filter(r=>r.location_id===l.id).length;
    return `<article class="location-card"><div class="location-icon">${kindIcons[l.kind]||'◇'}</div><h3>${escapeHtml(l.name)}</h3><p>${escapeHtml(l.description||kindNames[l.kind]||'Local monitorado')}</p><div class="location-detail"><span>${escapeHtml(kindNames[l.kind]||'Outro')}</span><span>${count} ${count===1?'lançamento':'lançamentos'}</span></div>${canWrite()?`<div class="row-actions"><button class="mini-btn" type="button" data-edit-location="${escapeHtml(l.id)}">Editar</button><button class="mini-btn danger" type="button" data-delete-location="${escapeHtml(l.id)}">Excluir</button></div>`:''}</article>`;
  }).join('');
}
function renderSettings(){
  $('org-name-edit').value=state.org.name;
  $('profile-name').value=state.profile?.full_name||state.user.user_metadata?.name||'';
  $('org-rename-form').querySelector('button').disabled=!canWrite();
}
function openModal(type,id,defaults=null){
  if(state.busy)return;
  if(!canWrite()){notify('Sua conta tem acesso somente de leitura.',true);return;}
  if(type==='reading'&&!state.locations.length){notify('Cadastre uma unidade antes do primeiro lançamento.',true);showView('locations');return;}
  state.modal={type,id};
  const reading=id&&type==='reading'?state.readings.find(r=>r.id===id):null;
  const location=id&&type==='location'?state.locations.find(l=>l.id===id):null;
  $('modal-kicker').textContent=id?'EDITAR REGISTRO':'NOVO REGISTRO';
  $('modal-title').textContent=type==='reading'?(id?'Editar lançamento':'Novo lançamento'):(type==='location'?(id?'Editar unidade':'Nova unidade'):'Nova organização');
  $('modal-submit').textContent=id?'Salvar alterações':'Criar';
  $('modal-save-next').hidden=type!=='reading';
  if(type==='reading'){
    $('modal-fields').innerHTML=`<div class="field"><label for="field-location">Unidade *</label><select id="field-location" required>${optionsHtml(state.locations.map(l=>({value:l.id,label:l.name})),reading?.location_id)}</select></div><div class="form-row"><div class="field"><label for="field-resource">Recurso *</label><select id="field-resource">${optionsHtml([{value:'water',label:'Água (m³)'},{value:'energy',label:'Energia (kWh)'}],reading?.resource||'water')}</select></div><div class="field"><label for="field-month">Mês de referência *</label><input id="field-month" type="month" required value="${reading?reading.period_date.substring(0,7):state.month}"/></div></div><div class="form-row"><div class="field"><label for="field-consumption">Consumo mensal *</label><input id="field-consumption" type="number" step="0.001" min="0" max="999999999" required placeholder="Ex.: 42.8" value="${reading?Number(reading.consumption):''}"/></div><div class="field"><label for="field-cost">Valor da conta (R$)</label><input id="field-cost" type="number" step="0.01" min="0" max="999999999" placeholder="Ex.: 278.50" value="${reading?.cost_brl===null||!reading?'':Number(reading.cost_brl)}"/></div></div><p class="helper">Informe o consumo do mês, não a leitura acumulada do medidor. O custo é opcional. Só pode haver um registro por recurso, mês e unidade.</p><div class="field"><label for="field-notes">Observações</label><textarea id="field-notes" maxlength="500" placeholder="Ex.: Manutenção no sistema hidráulico">${escapeHtml(reading?.notes||'')}</textarea></div><div class="field"><label for="field-bill-pdf">Fatura em PDF (opcional)</label><input id="field-bill-pdf" class="bill-file-input" type="file" accept=".pdf,application/pdf"/><p id="bill-file-status" class="helper">Selecione uma conta em PDF, até 10 MB. O documento ficará privado na sua organização.</p>${reading?.attachment_path?`<div class="bill-existing"><span><b>Fatura atual:</b> ${escapeHtml(reading.attachment_name||'Documento PDF')}</span><button type="button" class="mini-btn bill-link" data-download-bill="${escapeHtml(reading.id)}">Baixar PDF</button></div><label class="bill-remove"><input id="field-remove-bill" type="checkbox"/> Remover a fatura atual ao salvar</label>`:''}</div>`;
  } else if(type==='location'){
    $('modal-fields').innerHTML=`<div class="field"><label for="field-name">Nome da unidade *</label><input id="field-name" maxlength="100" minlength="2" required placeholder="Ex.: Loja Centro" value="${escapeHtml(location?.name||'')}"/></div><div class="field"><label for="field-kind">Categoria</label><select id="field-kind">${optionsHtml(Object.entries(kindNames).map(([value,label])=>({value,label})),location?.kind||'outro')}</select></div><div class="field"><label for="field-description">Descrição (opcional)</label><textarea id="field-description" maxlength="300" placeholder="Informações para identificar o local">${escapeHtml(location?.description||'')}</textarea></div>`;
  } else {
    $('modal-fields').innerHTML='<div class="field"><label for="field-name">Nome da organização *</label><input id="field-name" maxlength="100" minlength="2" required placeholder="Ex.: Rede de Lojas Primavera"/></div><p class="helper">A nova organização terá seus próprios dados e unidades, isolados das demais.</p>';
  }
  if(type==='reading'){
    if(defaults){
      $('field-location').value=defaults.location_id;
      $('field-resource').value=defaults.resource;
      $('field-month').value=defaults.month;
    }
    $('field-bill-pdf').addEventListener('change', (event)=>{
      const file=event.target.files?.[0];
      $('bill-file-status').textContent=file
        ? `${file.name} · ${(file.size/1024/1024).toFixed(2)} MB`
        : 'Selecione uma conta em PDF, até 10 MB. O documento ficará privado na sua organização.';
      if(file && $('field-remove-bill'))$('field-remove-bill').checked=false;
    });
  }
  $('modal-overlay').hidden=false;
  $('modal-fields').querySelector('input,select')?.focus();
}
function closeModal(force=false){if(state.busy&&force!==true)return;$('modal-overlay').hidden=true;state.modal=null;}
async function validateBillPdf(file){
  if(!file)return;
  if(file.size===0 || file.size>MAX_BILL_SIZE)throw Error('O PDF precisa ter até 10 MB e não pode estar vazio.');
  if(!/\.pdf$/i.test(file.name) || (file.type && !['application/pdf','application/octet-stream'].includes(file.type)))throw Error('Selecione um arquivo PDF válido.');
  // Uma checagem simples do cabecalho evita extensoes trocadas, sem substituir verificacao antimalware.
  const signature=new TextDecoder().decode(await file.slice(0,1024).arrayBuffer());
  if(!signature.includes('%PDF-'))throw Error('Esse arquivo não contém um cabeçalho de PDF válido.');
}
async function uploadBillPdf(file,readingId){
  const path=`${state.org.id}/${readingId}/${crypto.randomUUID()}.pdf`;
  const {error}=await db.storage.from(BILL_BUCKET).upload(path,file,{
    contentType:'application/pdf',upsert:false,cacheControl:'3600'
  });
  if(error)throw Error(`Não foi possível enviar o PDF: ${printError(error)}`);
  return path;
}
async function removeBillPaths(paths){
  if(!paths.length)return null;
  const {error}=await db.storage.from(BILL_BUCKET).remove(paths);
  return error;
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
async function saveModal(event){
  event.preventDefault();if(!state.modal||state.busy)return;
  const {type,id}=state.modal;
  const saveNext=type==='reading'&&event.submitter?.id==='modal-save-next';
  let nextDefaults=null;
  const btn=$('modal-submit');btn.disabled=true;state.busy=true;
  $('modal-save-next').disabled=true;
  $('modal-close').disabled=true;$('modal-cancel').disabled=true;$('org-select').disabled=true;
  let newUploadedPath=null, readingSaved=false;
  try{
    let res,createdId,obsoletePath=null;
    if(type==='reading'){
      const consumption=Number($('field-consumption').value),costValue=$('field-cost').value.trim();
      if(!Number.isFinite(consumption)||consumption<0||consumption>999999999)throw Error('Consumo inválido.');
      const cost=costValue===''?null:Number(costValue);
      if(cost!==null&&(!Number.isFinite(cost)||cost<0||cost>999999999))throw Error('Valor da conta inválido.');
      const selectedFile=$('field-bill-pdf').files?.[0]||null;
      await validateBillPdf(selectedFile);
      const previous=id?state.readings.find(r=>r.id===id):null;
      if(id&&!previous)throw Error('Lançamento não encontrado. Recarregue a página.');
      const readingId=id||crypto.randomUUID();
      const removing=!selectedFile&&!!$('field-remove-bill')?.checked;
      let attachmentPath=previous?.attachment_path||null;
      let attachmentName=previous?.attachment_name||null;
      if(selectedFile){
        btn.textContent='Enviando PDF...';
        newUploadedPath=await uploadBillPdf(selectedFile,readingId);
        attachmentPath=newUploadedPath;
        attachmentName=selectedFile.name.slice(0,180);
      }else if(removing){
        attachmentPath=null;attachmentName=null;
      }
      const payload={organization_id:state.org.id,location_id:$('field-location').value,resource:$('field-resource').value,period_date:monthDate($('field-month').value),consumption,cost_brl:cost,notes:$('field-notes').value.trim(),attachment_path:attachmentPath,attachment_name:attachmentName};
      btn.textContent='Salvando...';
      res=id
        ? await db.from('readings').update(payload).eq('id',id).eq('organization_id',state.org.id)
        : await db.from('readings').insert({...payload,id:readingId,created_by:state.user.id});
      if(res.error)throw res.error;
      readingSaved=true;
      if(saveNext)nextDefaults={location_id:payload.location_id,resource:payload.resource,month:offsetMonth(payload.period_date.substring(0,7),1)};
      if(previous?.attachment_path&&previous.attachment_path!==attachmentPath){obsoletePath=previous.attachment_path;}
    } else if(type==='location'){
      const payload={organization_id:state.org.id,name:$('field-name').value.trim(),kind:$('field-kind').value,description:$('field-description').value.trim()};
      res=id?await db.from('locations').update(payload).eq('id',id).eq('organization_id',state.org.id):await db.from('locations').insert(payload);
      if(res.error)throw res.error;
    } else {
      const payload={name:$('field-name').value.trim(),created_by:state.user.id};
      // Gerar o ID antes da insercao evita consultar uma linha antes da criacao do owner via trigger.
      createdId=crypto.randomUUID();
      res=await db.from('organizations').insert({...payload,id:createdId});
      if(res.error)throw res.error;
    }
    closeModal(true);
    if(type==='org')await loadOrganizations(createdId);
    else await loadData();
    if(obsoletePath){
      const cleanupError=await removeBillPaths([obsoletePath]);
      if(cleanupError){console.warn('Falha ao remover PDF antigo:',cleanupError);notify('Lançamento salvo, mas o PDF antigo não pôde ser removido do Storage.',true);}
    }
    notify(id?'Alterações salvas com sucesso.':'Registro criado com sucesso.');
  }catch(e){
    nextDefaults=null;
    if(newUploadedPath&&!readingSaved){
      const cleanupError=await removeBillPaths([newUploadedPath]);
      if(cleanupError)console.warn('PDF enviado mas não removido após falha:',cleanupError);
    }
    notify(e.code==='23505'?'Já existe um lançamento desse recurso, mês e unidade.':printError(e),true);
  }finally{
    btn.disabled=false;btn.textContent=id?'Salvar alterações':'Criar';state.busy=false;
    $('modal-save-next').disabled=false;
    $('modal-close').disabled=false;$('modal-cancel').disabled=false;$('org-select').disabled=false;
  }
  if(nextDefaults){
    const existing=state.readings.find(r=>r.location_id===nextDefaults.location_id&&r.resource===nextDefaults.resource&&r.period_date===monthDate(nextDefaults.month));
    if(existing){
      notify('O próximo mês já tem um lançamento. Você pode revisá-lo na edição.');
      openModal('reading',existing.id);
    }else{
      openModal('reading',undefined,nextDefaults);
      $('field-consumption').focus();
    }
  }
}
async function deleteItem(type,id){
  if(!canWrite())return;
  const loc=state.locations.find(l=>l.id===id);
  const affected=type==='location'?state.readings.filter(r=>r.location_id===id).length:0;
  const prompt=type==='location'?`Excluir a unidade "${loc?.name||''}"? ${affected} lançamento(s) vinculado(s) também serão apagados. Esta ação não pode ser desfeita.`:'Excluir este lançamento permanentemente?';
  if(!window.confirm(prompt))return;
  try{
    const paths=state.readings.filter(r=>type==='location'?r.location_id===id:r.id===id)
      .map(r=>r.attachment_path).filter(Boolean);
    const table=type==='location'?'locations':'readings';
    const {error}=await db.from(table).delete().eq('id',id).eq('organization_id',state.org.id);
    if(error)throw error;
    await loadData();
    const cleanupError=await removeBillPaths(paths);
    if(cleanupError){console.warn('Documentos órfãos no Storage:',cleanupError);notify('Registro excluído, mas alguns PDFs podem ter permanecido no Storage.',true);}
    else notify('Registro excluído.');
  }catch(e){notify(printError(e),true);}
}
async function createOrg(event){
  event.preventDefault();
  const btn=event.currentTarget.querySelector('button');btn.disabled=true;
  try{
    const name=$('first-org-name').value.trim();if(name.length<2)throw Error('Nome muito curto.');
    // O gatilho cria o membro owner apos INSERT; nao usar RETURNING/.select() aqui.
    const id=crypto.randomUUID();
    const {error}=await db.from('organizations').insert({id,name,created_by:state.user.id});
    if(error)throw error;
    await loadOrganizations(id);notify('Organização criada. Agora cadastre sua primeira unidade.');showView('locations');
  }catch(e){notify(printError(e),true)}finally{btn.disabled=false;}
}
function csvCell(value){let v=String(value??'');if(/^[\s]*[=+@\-]/.test(v))v="'"+v;return `"${v.replaceAll('"','""')}"`;}
function exportCsv(){
  const rows=filteredReadings();if(!rows.length){notify('Não há registros nos filtros atuais.',true);return;}
  const header=['Organização','Unidade','Recurso','Período','Consumo','Unidade de medida','Custo (BRL)','Observações','PDF anexado'];
  const data=rows.map(r=>[state.org.name,state.locations.find(l=>l.id===r.location_id)?.name||'',resourceName(r.resource),r.period_date,Number(r.consumption).toFixed(3),resourceUnit(r.resource),r.cost_brl===null?'':Number(r.cost_brl).toFixed(2),r.notes,r.attachment_path?'Sim':'Não']);
  const csv='\ufeff'+[header,...data].map(cols=>cols.map(csvCell).join(';')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'}));
  const a=document.createElement('a');a.href=url;a.download=`fluxoclaro-${state.month}.csv`;a.click();URL.revokeObjectURL(url);
  notify('CSV exportado.');
}
function closeMobile(){$('sidebar').classList.remove('open');$('mobile-shade').hidden=true;}
function setupEvents(){
  document.querySelectorAll('[data-view]').forEach(btn=>btn.addEventListener('click',()=>showView(btn.dataset.view)));
  $('all-readings-link').addEventListener('click',()=>showView('readings'));
  $('overview-month').addEventListener('change',e=>{if(e.target.value){state.month=e.target.value;renderOverview();}});
  document.querySelectorAll('[data-chart]').forEach(btn=>btn.addEventListener('click',()=>{state.chart=btn.dataset.chart;renderChart();}));
  for(const id of ['readings-resource','readings-location','readings-month'])$(id).addEventListener('change',renderReadings);
  $('clear-reading-filters').addEventListener('click',()=>{$('readings-resource').value='all';$('readings-location').value='all';$('readings-month').value='';renderReadings();});
  $('export-csv').addEventListener('click',exportCsv);
  for(const id of ['top-new-reading','new-reading'])$(id).addEventListener('click',()=>openModal('reading'));
  $('new-location').addEventListener('click',()=>openModal('location'));
  $('new-org-link').addEventListener('click',()=>openModal('org'));
  $('org-select').addEventListener('change',async e=>{state.org=selectOrg(e.target.value);storageSet('fluxoclaro_org',state.org.id);$('org-title').textContent=state.org.name;$('org-name-edit').value=state.org.name;loading(true,'Carregando organização...');try{await loadData();}catch(err){notify(printError(err),true);loading(false);}});
  $('modal-form').addEventListener('submit',saveModal);
  $('modal-close').addEventListener('click',closeModal);$('modal-cancel').addEventListener('click',closeModal);
  $('modal-overlay').addEventListener('click',e=>{if(e.target===$('modal-overlay'))closeModal()});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal()});
  document.body.addEventListener('click',e=>{
    const b=e.target.closest('[data-download-bill],[data-edit-reading],[data-delete-reading],[data-edit-location],[data-delete-location],[data-quick]');
    if(!b)return;
    if(b.dataset.downloadBill)downloadBill(b.dataset.downloadBill);
    else if(b.dataset.editReading)openModal('reading',b.dataset.editReading);
    else if(b.dataset.deleteReading)deleteItem('reading',b.dataset.deleteReading);
    else if(b.dataset.editLocation)openModal('location',b.dataset.editLocation);
    else if(b.dataset.deleteLocation)deleteItem('location',b.dataset.deleteLocation);
    else if(b.dataset.quick)openModal(b.dataset.quick);
  });
  $('onboard-form').addEventListener('submit',createOrg);
  const logout=async()=>{await db.auth.signOut();location.replace('index.html');};
  $('logout').addEventListener('click',logout);$('onboard-signout').addEventListener('click',logout);
  $('mobile-menu').addEventListener('click',()=>{$('sidebar').classList.add('open');$('mobile-shade').hidden=false});
  $('mobile-shade').addEventListener('click',closeMobile);
  $('org-rename-form').addEventListener('submit',async e=>{
    e.preventDefault();if(!canWrite())return;
    const name=$('org-name-edit').value.trim();
    if(name.length<2){notify('Informe um nome válido.',true);return;}
    const {error}=await db.from('organizations').update({name}).eq('id',state.org.id);
    if(error)return notify(printError(error),true);
    await loadOrganizations(state.org.id);notify('Organização atualizada.');
  });
  $('profile-form').addEventListener('submit',async e=>{
    e.preventDefault();const full_name=$('profile-name').value.trim();
    if(!full_name){notify('Informe um nome.',true);return;}
    const {error}=await db.from('profiles').update({full_name}).eq('id',state.user.id);
    if(error)return notify(printError(error),true);
    state.profile={...state.profile,full_name};$('user-name').textContent=full_name;$('user-avatar').textContent=full_name[0].toUpperCase();notify('Perfil atualizado.');
  });
}
async function boot(){
  $('overview-month').value=state.month;
  try{
    if(!(await requireSession()))return;
    setupEvents();
    await loadOrganizations();
  } catch(e){loading(false);notify(`Erro na conexão com o banco: ${printError(e)}. Confira se executou supabase/schema.sql.`,true);$('app-shell').hidden=false;}
}
boot();
