const compare = (a, b) => a.localeCompare(b, undefined, {numeric:true, sensitivity:'base'});
const numberKey = value => String(value ?? '').trim().toUpperCase();

export const ATW_COLUMNS = ['ATW No.', 'Source mill', 'Total ATW Quantity', 'Withdrawal Quantity', 'DR #', 'Shipping date', 'Sailing date', 'Balance', 'Status'];

function createSummary() {
  return {linked:0, dr:null, shipd:'', sailingDates:new Set()};
}

function addIssueToSummary(entry, issue) {
  entry.linked += +issue.qty || 0;
  const dr = String(issue?.dr ?? '').trim();
  if (dr) {
    const date = String(issue?.date ?? '');
    const seq = +issue?.seq || 0;
    const prev = entry.dr;
    if (!prev || date > prev.date || (date === prev.date && seq >= prev.seq)) {
      entry.dr = {date, seq, value:dr};
    }
  }
  const shipd = String(issue?.shipd ?? '').trim();
  if (shipd && (!entry.shipd || shipd > entry.shipd)) {
    entry.shipd = shipd;
  }
  const sail = String(issue?.sail ?? '').trim();
  if (sail) entry.sailingDates.add(sail);
}

function finalizeSummary(raw) {
  const sailingDates = [...raw.sailingDates].sort();
  const sailingDate = sailingDates[sailingDates.length - 1] ?? '';
  return {
    linked: Number(raw.linked.toFixed(6)),
    dr: raw.dr ? raw.dr.value : '',
    shipd: raw.shipd,
    sailingDates,
    sailingDate,
    sail: sailingDate
  };
}

function withdrawalSummaries(issues) {
  const byAtw = new Map();
  for (const issue of Array.isArray(issues) ? issues : []) {
    const key = numberKey(issue?.atw);
    if (!key) continue;
    let entry = byAtw.get(key);
    if (!entry) {
      entry = createSummary();
      byAtw.set(key, entry);
    }
    addIssueToSummary(entry, issue);
  }
  const result = new Map();
  for (const [key, entry] of byAtw) result.set(key, finalizeSummary(entry));
  return result;
}

export function withdrawalSummaryForAtw(issues, atw) {
  const target = numberKey(atw);
  if (!target) return finalizeSummary(createSummary());
  const entry = createSummary();
  for (const issue of Array.isArray(issues) ? issues : []) {
    if (numberKey(issue?.atw) !== target) continue;
    addIssueToSummary(entry, issue);
  }
  return finalizeSummary(entry);
}

export function sailingDatesForAtw(issues, atw) {
  return withdrawalSummaryForAtw(issues, atw).sailingDates;
}

export function atwRows(state) {
  const summaries = withdrawalSummaries(state.issues);
  const empty = finalizeSummary(createSummary());
  return (Array.isArray(state.atws) ? state.atws : []).filter(record => record && numberKey(record.atw)).map(record => {
    const key = numberKey(record.atw);
    const summary = summaries.get(key) ?? empty;
    const linked = summary.linked;
    const manual = record.wd != null
      ? (+record.wd || 0)
      : (!linked && record.withdrawalQty != null ? (+record.withdrawalQty || 0) : 0);
    const withdrawn = Number((manual + linked).toFixed(6));
    const quantity = +record.qty || 0;
    const balance = Number((quantity - withdrawn).toFixed(6));
    const fallbackDr = String(record.dr ?? '').trim();
    const fallbackShip = String(record.ship ?? '').trim();
    const dr = summary.dr || fallbackDr;
    const ship = summary.shipd || fallbackShip;
    const sailingDates = summary.sailingDates;
    const sailingDate = summary.sailingDate;
    const shipped = !!ship;
    return {
      ...record,
      dr,
      ship,
      fallbackDr,
      fallbackShip,
      drFromW: !!summary.dr,
      shipFromW: !!summary.shipd,
      shipped,
      quantity,
      manual,
      linked,
      withdrawn,
      balance,
      sailingDates,
      sailingDate,
      sail: sailingDate,
      status: !shipped ? 'Not shipped' : balance > 0 ? 'Shipped, balance left' : 'Shipped'
    };
  }).sort((a, b) => Number(!!a.shipped) - Number(!!b.shipped) || compare(String(a.atw), String(b.atw)));
}

export function atwMillTotals(rows) {
  const mills = new Map();
  for (const row of rows) {
    const name = String(row.mill || '').trim() || 'No source mill';
    const mill = mills.get(name) ?? {name, count:0, shipped:0, pending:0, pendingCount:0};
    mill.count++;
    if (row.shipped) mill.shipped += row.quantity;
    else {
      mill.pending += row.quantity;
      mill.pendingCount++;
    }
    mills.set(name, mill);
  }
  return [...mills.values()].sort((a, b) => compare(a.name, b.name));
}

export function atwValues(row) {
  return [row.atw, row.mill, row.quantity, row.withdrawn, row.dr, row.ship, row.sail, row.balance, row.status];
}
