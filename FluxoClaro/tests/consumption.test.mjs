import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize,summaryDifference,reconcile,difference,validateMeasurement,offsetMonth} from '../consumption.js';

const org='org-a',loc='local-a';
const point=(id,scope='independent',parent_point_id=null,resource='water')=>({id,organization_id:org,location_id:loc,resource,scope,parent_point_id,active:true});
const reading=(point_id,consumption,extra={})=>({id:point_id,point_id,organization_id:org,location_id:loc,resource:'water',period_date:'2026-11-01',consumption,cost_brl:null,period_start:'2026-11-01',period_end:'2026-11-30',...extra});
const points=[point('geral','total'),point('apto1','individual','geral'),point('apto2','individual','geral')];
const records=[reading('geral',300,{coverage_confirmed:true,coverage_point_ids:['apto1','apto2'],cost_brl:600}),reading('apto1',120,{cost_brl:200}),reading('apto2',140,{cost_brl:300})];

test('organização simples e condomínio coletivo usam somente dados informados',()=>{
  for(const scope of ['independent','total']){
    const s=summarize([reading('p',42,{cost_brl:150})],[point('p',scope)],'2026-11','water');
    assert.equal(s.total,42);assert.equal(s.cost,150);assert.equal(s.count,1);
  }
});
test('geral + individuais não duplicam consumo ou custo; diferença é 40 m³',()=>{
  const s=summarize(records,points,'2026-11','water');assert.equal(s.total,300);assert.equal(s.cost,600);
  const r=reconcile(records,points,'geral','2026-11');assert.equal(r.available,true);assert.equal(r.individualTotal,260);assert.equal(r.difference,40);
});
test('medição mista não trata soma parcial como todas as unidades',()=>{
  const r=reconcile([{...records[0],coverage_confirmed:false},records[1]],points,'geral','2026-11');
  assert.equal(r.available,false);assert.equal(r.individualTotal,120);assert.match(r.reason,/parcial/);
});
test('ausência de individuais e datas incompatíveis impedem diferença',()=>{
  assert.equal(reconcile([records[0]],points,'geral','2026-11').available,false);
  assert.equal(reconcile(records.map(r=>r.point_id==='apto2'?{...r,period_start:'2026-10-31'}:r),points,'geral','2026-11').available,false);
  assert.equal(reconcile(records.map(r=>({...r,period_start:null,period_end:null})),points,'geral','2026-11').available,false);
});
test('cobertura histórica usa snapshot e não inventa cobertura de novos pontos',()=>{
  const extra=point('apto3','individual','geral');
  assert.equal(reconcile(records,[...points,extra],'geral','2026-11').available,true);
});
test('múltiplas instalações e energia independente somam; submedidor não soma',()=>{
  const ps=[point('p1','total',null,'energy'),point('p2','individual','p1','energy'),point('p3','independent',null,'energy')];
  const rs=[reading('p1',100,{resource:'energy'}),reading('p2',40,{resource:'energy'}),reading('p3',25,{resource:'energy'})];
  assert.equal(summarize(rs,ps,'2026-11','energy').total,125);
});
test('comparação exige mesmos pontos e períodos mensais compatíveis',()=>{
  const now=reading('p',120),old=reading('p',100,{period_date:'2026-10-01',period_start:'2026-10-01',period_end:'2026-10-31'});
  // Meses-calendário têm durações diferentes e continuam comparáveis por referência.
  assert.ok(Math.abs(difference(now,old)-20)<0.001);
  const aligned={...old,period_end:'2026-10-30'};
  assert.ok(Math.abs(difference(now,aligned)-20)<0.001);
  assert.equal(difference(now,{...old,period_start:'2026-10-05'}),null);
  assert.equal(summaryDifference(summarize([now],[point('p')],'2026-11','water'),summarize([{...aligned,point_id:'other'}],[point('other')],'2026-10','water')),null);
});
test('histórico sem datas permite comparação por referência e sinaliza origem legada',()=>{
  const p={...point('old'),is_legacy:true};const r=reading('old',10,{period_start:null,period_end:null});
  assert.equal(summarize([r],[p],'2026-11','water').legacy,true);
  assert.equal(difference(r,{...r,consumption:5,period_date:'2026-10-01'}),100);
  assert.equal(difference(r,{...r,consumption:5,period_date:'2026-09-01'}),null);
});
test('pontos com janelas de leitura distintas não geram total de consumo',()=>{
  const s=summarize([reading('a',100),reading('b',50,{period_start:'2026-10-20',period_end:'2026-11-20'})],[point('a'),point('b')],'2026-11','water');
  assert.equal(s.total,null);assert.equal(s.aligned,false);
});
test('validação rejeita vínculo entre organizações, medidor errado, valores e datas inválidos',()=>{
  const p=point('p');const r=reading('p',1,{meter_id:null});assert.doesNotThrow(()=>validateMeasurement(r,p));
  for(const bad of [{organization_id:'org-b'},{consumption:-1},{cost_brl:Infinity},{period_start:'2026-12-01'},{period_end:null},{meter_id:'outro'},{source:'invoice',has_invoice:false}]){
    assert.throws(()=>validateMeasurement({...r,...bad},p));
  }
  assert.equal(offsetMonth('2026-12',1),'2027-01');
});
