const compare = (a, b) => a.localeCompare(b, undefined, {numeric:true, sensitivity:'base'});
const numberKey = value => String(value ?? '').trim().toUpperCase();

export const ATW_COLUMNS = ['ATW No.', 'Source mill', 'Total ATW Quantity', 'DR #', 'Shipping date', 'Withdrawal Quantity', 'Balance', 'Status'];

function withdrawalTotals(issues) {
  const withdrawals = new Map();
  for (const issue of Array.isArray(issues) ? issues : []) {
    const key = numberKey(issue?.atw);
    if (key) withdrawals.set(key, (withdrawals.get(key) ?? 0) + (+issue.qty || 0));
  }
  return withdrawals;
}

export function sailingDatesForAtw(issues, atw) {
  const target = numberKey(atw);
  if (!target) return [];
  const dates = new Set();
  for (const issue of Array.isArray(issues) ? issues : []) {
    if (numberKey(issue?.atw) !== target) continue;
    const sail = String(issue?.sail ?? '').trim();
    if (sail) dates.add(sail);
  }
  return [...dates].sort();
}

function withdrawalSailingDates(issues) {
  const byAtw = new Map();
  for (const issue of Array.isArray(issues) ? issues : []) {
    const key = numberKey(issue?.atw);
    const sail = String(issue?.sail ?? '').trim();
    if (!key || !sail) continue;
    let dates = byAtw.get(key);
    if (!dates) {
      dates = new Set();
      byAtw.set(key, dates);
    }
    dates.add(sail);
  }
  const result = new Map();
  for (const [key, dates] of byAtw) result.set(key, [...dates].sort());
  return result;
}

export function atwRows(state) {
  const withdrawals = withdrawalTotals(state.issues);
  const sailingByAtw = withdrawalSailingDates(state.issues);
  return (Array.isArray(state.atws) ? state.atws : []).filter(record => record && numberKey(record.atw)).map(record => {
    const key = numberKey(record.atw);
    const withdrawn = record.withdrawalQty ?? withdrawals.get(key) ?? 0;
    const quantity = +record.qty || 0;
    const balance = Number((quantity - withdrawn).toFixed(6));
    const sailingDates = sailingByAtw.get(key) ?? [];
    const sailingDate = sailingDates[sailingDates.length - 1] ?? '';
    return {...record, quantity, withdrawn, balance, sailingDates, sailingDate, status:!record.ship ? 'Not shipped' : balance > 0 ? 'Shipped, balance left' : 'Shipped'};
  }).sort((a, b) => Number(!!a.ship) - Number(!!b.ship) || compare(String(a.atw), String(b.atw)));
}

export function atwMillTotals(rows) {
  const mills = new Map();
  for (const row of rows) {
    const name = String(row.mill || '').trim() || 'No source mill';
    const mill = mills.get(name) ?? {name, count:0, shipped:0, pending:0, pendingCount:0};
    mill.count++;
    if (row.ship) mill.shipped += row.quantity;
    else {
      mill.pending += row.quantity;
      mill.pendingCount++;
    }
    mills.set(name, mill);
  }
  return [...mills.values()].sort((a, b) => compare(a.name, b.name));
}

export function atwValues(row) {
  return [row.atw, row.mill, row.quantity, row.dr, row.ship, row.withdrawn, row.balance, row.status];
}
