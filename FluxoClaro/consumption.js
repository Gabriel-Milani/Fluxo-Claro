// Regras puras de análise. Sem chamadas ao banco nem dados de demonstração.
export const monthDate = month => `${month}-01`;
export function offsetMonth(month, offset) {
  const [year, value] = month.slice(0, 7).split('-').map(Number);
  const date = new Date(Date.UTC(year, value - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}
function shiftDate(date, offset, monthEnd = false) {
  const month = offsetMonth(date, offset);
  const [year, value] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, value, 0)).getUTCDate();
  const oldLast = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
  const day = monthEnd && Number(date.slice(8, 10)) === oldLast ? last : Math.min(Number(date.slice(8, 10)), last);
  return `${month}-${String(day).padStart(2, '0')}`;
}
export function compatiblePeriods(current, previous) {
  if (!current || !previous) return false;
  if (previous.period_date !== monthDate(offsetMonth(current.period_date, -1))) return false;
  if (!current.period_start && !previous.period_start) return true; // comparação por referência, não reconciliação
  if (!current.period_start || !previous.period_start) return false;
  return current.period_start === shiftDate(previous.period_start, 1) &&
    current.period_end === shiftDate(previous.period_end, 1, true);
}
export function difference(current, previous) {
  if (!current || !previous || Number(previous.consumption) <= 0 || !compatiblePeriods(current, previous)) return null;
  return (Number(current.consumption) / Number(previous.consumption) - 1) * 100;
}
export function summarize(readings, points, month, resource) {
  const roots = points.filter(p => p.resource === resource && !p.parent_point_id);
  const ids = new Set(roots.map(p => p.id));
  const records = readings.filter(r => r.period_date === monthDate(month) && r.resource === resource && ids.has(r.point_id));
  const costs = records.filter(r => r.cost_brl !== null && r.cost_brl !== undefined);
  const aligned = records.every(r => r.period_start === records[0]?.period_start && r.period_end === records[0]?.period_end);
  return {
    records, count: records.length,
    aligned,
    total: aligned ? records.reduce((sum, r) => sum + Number(r.consumption), 0) : null,
    cost: costs.length ? costs.reduce((sum, r) => sum + Number(r.cost_brl), 0) : null,
    costCount: costs.length,
    expected: roots.filter(p => p.active || records.some(r => r.point_id === p.id)).length,
    legacy: records.some(r => points.find(p => p.id === r.point_id)?.is_legacy),
  };
}
export function summaryDifference(current, previous) {
  if (!current.count || current.total === null || previous.total === null || current.count !== previous.count || previous.total <= 0) return null;
  if (!current.records.every(r => compatiblePeriods(r, previous.records.find(p => p.point_id === r.point_id)))) return null;
  return (current.total / previous.total - 1) * 100;
}
export function reconcile(readings, points, generalId, month) {
  const general = points.find(p => p.id === generalId && p.scope === 'total');
  if (!general) return { available: false, reason: 'Selecione um ponto geral.' };
  const total = readings.find(r => r.point_id === generalId && r.period_date === monthDate(month));
  const known = points.filter(p => p.parent_point_id === generalId && p.scope === 'individual');
  const expected = total?.coverage_confirmed ? total.coverage_point_ids || [] : known.filter(p => p.active).map(p => p.id);
  const individuals = readings.filter(r => expected.includes(r.point_id) && r.period_date === monthDate(month));
  const base = { available: false, count: individuals.length, expected: expected.length,
    individualTotal: individuals.length ? individuals.reduce((sum, r) => sum + Number(r.consumption), 0) : null };
  if (!total) return { ...base, reason: 'Falta o lançamento do ponto geral.' };
  if (!expected.length) return { ...base, reason: 'Sem cobertura individual cadastrada. Nenhum consumo individual foi presumido.' };
  if (!total.coverage_confirmed) return { ...base, reason: 'Cobertura parcial ou não confirmada neste período. A soma disponível não representa todas as unidades.' };
  if (individuals.length !== expected.length) return { ...base, reason: 'Faltam lançamentos individuais para a cobertura confirmada.' };
  if (!total.period_start || !total.period_end || individuals.some(r => r.period_start !== total.period_start || r.period_end !== total.period_end)) {
    return { ...base, reason: 'Datas de leitura ausentes ou diferentes. A diferença não pode ser calculada.' };
  }
  return { ...base, available: true, total: Number(total.consumption), difference: Number(total.consumption) - base.individualTotal };
}
export function validateMeasurement(payload, point, meters = []) {
  if (!point || point.id !== payload.point_id || point.organization_id !== payload.organization_id || point.location_id !== payload.location_id || point.resource !== payload.resource) throw Error('Ponto incompatível com a organização ou local.');
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(payload.period_date)) throw Error('Informe o mês de referência.');
  if (!Number.isFinite(payload.consumption) || payload.consumption < 0 || payload.consumption > 999999999) throw Error('Consumo inválido.');
  if (payload.cost_brl !== null && (!Number.isFinite(payload.cost_brl) || payload.cost_brl < 0 || payload.cost_brl > 999999999)) throw Error('Valor da fatura inválido.');
  if (Boolean(payload.period_start) !== Boolean(payload.period_end)) throw Error('Preencha as duas datas de leitura ou deixe ambas vazias.');
  if (payload.period_start && (payload.period_end < payload.period_start || (Date.parse(payload.period_end) - Date.parse(payload.period_start)) / 86400000 > 366)) throw Error('Período de leitura inválido (máximo de 366 dias).');
  if (payload.meter_id) {
    const meter = meters.find(m => m.id === payload.meter_id && m.point_id === point.id);
    if (!meter || !payload.period_start || payload.period_start < meter.installed_on || (meter.retired_on && payload.period_end > meter.retired_on)) throw Error('Informe datas dentro do período de uso do medidor.');
  }
  if (payload.source === 'invoice' && !payload.has_invoice) throw Error('Vincule uma fatura para usar esta origem.');
}
