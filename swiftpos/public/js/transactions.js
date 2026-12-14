// Transaction history: search, filter, inspect, reprint and void. Used by the register and the back office.
async function mountTransactions(root, opts = {}) {
  root.innerHTML = `
    <div class="row">${opts.title ? `<h1 class="grow">${opts.title}</h1>` : ''}${rangeCtl('tx-range', opts.range || 'today')}
      <input class="inp" id="tx-q" type="search" placeholder="Receipt, customer, cashier, item or SKU" style="width:260px">
      <select class="inp" id="tx-method" style="width:auto"><option value="">All payments</option><option value="cash">Cash</option><option value="card">Card</option><option value="mobile">Mobile</option></select>
      <select class="inp" id="tx-status" style="width:auto"><option value="">All statuses</option><option value="completed">Completed</option><option value="void">Void</option></select>
      ${opts.register ? `<label class="check" style="margin:0"><input type="checkbox" id="tx-reg"> Register ${esc(opts.register)} only</label>` : ''}
      <button class="btn sm" id="tx-csv">Export CSV</button></div>
    <div class="kv" id="tx-sum"></div>
    <div id="tx-list"></div>`;
  let rows = [], timer;
  const load = async () => {
    const qs = new URLSearchParams(rangeQS('tx-range'));
    if ($('tx-q').value.trim()) qs.set('q', $('tx-q').value.trim());
    if ($('tx-method').value) qs.set('method', $('tx-method').value);
    if ($('tx-status').value) qs.set('status', $('tx-status').value);
    if ($('tx-reg')?.checked) qs.set('register', opts.register);
    rows = await API.get('/sales?' + qs);
    const done = rows.filter(r => r.status === 'completed'), total = done.reduce((a, r) => a + r.total, 0);
    $('tx-sum').innerHTML = `<div><small>Transactions</small><b>${done.length}</b></div><div><small>Total</small><b class="num">${money(total)}</b></div>
      <div><small>Average</small><b class="num">${money(done.length ? total / done.length : 0)}</b></div><div><small>Voided</small><b>${rows.length - done.length}</b></div>`;
    $('tx-list').innerHTML = txTable(rows, 'No transactions match these filters.');
  };
  $('tx-list').onclick = e => { const tr = e.target.closest('tr[data-sale]'); if (tr) openTransaction(Number(tr.dataset.sale), () => attempt(load)); };
  $('tx-q').oninput = () => { clearTimeout(timer); timer = setTimeout(() => attempt(load), 300); };
  $('tx-method').onchange = $('tx-status').onchange = () => attempt(load);
  if ($('tx-reg')) $('tx-reg').onchange = () => attempt(load);
  $('tx-csv').onclick = () => downloadCsv('transactions.csv', [['Receipt', 'Date', 'Cashier', 'Register', 'Customer', 'Items', 'Method', 'Subtotal', 'Discount', 'Points redeemed', 'Tax', 'Total', 'Tendered', 'Change', 'Points earned', 'Status', 'Note'],
    ...rows.map(s => [s.receipt_no, s.created_at, s.cashier, s.register_id, s.customer_name, s.item_count, s.method, s.subtotal, s.discount, s.points_redeemed, s.tax, s.total, s.tendered, s.change_due, s.points_earned, s.status, s.note])]);
  wireRange('tx-range', load);
  await load();
}

function txTable(rows, empty) {
  return `<div class="tbl-wrap"><table><thead><tr><th>Time</th><th>Receipt</th><th>Customer</th><th>Cashier</th><th class="r">Items</th><th>Payment</th><th class="r">Total</th><th>Status</th></tr></thead><tbody>
    ${rows.length ? rows.map(s => `<tr class="click" data-sale="${s.id}" tabindex="0">
      <td>${dt(s.created_at)}</td><td class="num">${esc(s.receipt_no)}</td><td>${esc(s.customer_name || 'Walk-in')}</td><td>${esc(s.cashier)}</td>
      <td class="r num">${s.item_count ?? ''}</td><td>${esc(s.method)}</td><td class="r num">${money(s.total)}</td>
      <td><span class="tag ${s.status === 'completed' ? 'ok' : 'bad'}">${s.status}</span></td></tr>`).join('')
    : `<tr><td colspan="8" class="muted">${empty}</td></tr>`}</tbody></table></div>`;
}
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches?.('tr[data-sale]')) e.target.click(); });

async function openTransaction(id, onChange) {
  const { sale: s, items, customer } = await API.get('/sales/' + id);
  const line = (l, v, cls = '') => `<div class="line ${cls}"><span>${l}</span><span class="num">${v}</span></div>`;
  const { el, close } = showModal(`
    <div class="row"><h2 class="grow" style="margin:0">Receipt ${esc(s.receipt_no)}</h2><span class="tag ${s.status === 'completed' ? 'ok' : 'bad'}">${s.status}</span></div>
    <div class="kv" style="margin-top:14px">
      <div><small>Date</small><b>${dt(s.created_at)}</b></div><div><small>Cashier</small><b>${esc(s.cashier)}</b></div>
      <div><small>Register</small><b>${esc(s.register_id)}</b></div><div><small>Payment</small><b>${esc(s.method)}</b></div>
      <div><small>Customer</small><b>${esc(s.customer_name || 'Walk-in')}</b>${customer ? `<small>${customer.points} points now</small>` : ''}</div>
      ${s.customer_id ? `<div><small>Points</small><b>+${s.points_earned || 0} / −${s.points_redeemed || 0}</b>${s.redeem_auth ? `<small>authorized by ${esc(s.redeem_auth)}</small>` : ''}</div>` : ''}
      ${s.age_min ? `<div><small>Age check</small><b>${s.age_min}+ verified</b><small>by ${esc(s.age_verified_by)} (${s.age_method === 'dob' ? 'date of birth' : 'ID'})</small></div>` : ''}
    </div>
    <div class="tbl-wrap"><table><thead><tr><th>Item</th><th>SKU</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Total</th></tr></thead><tbody>
      ${items.map(i => `<tr><td>${esc(i.name)}${i.taxable ? '' : ' <span class="tag">No tax</span>'}${i.category ? `<div class="muted" style="font-size:11px">${esc(i.category)}</div>` : ''}</td>
        <td class="num">${esc(i.sku || '')}</td><td class="r num">${i.qty}</td><td class="r num">${money(i.price)}</td><td class="r num">${money(i.line_total)}</td></tr>`).join('')}
    </tbody></table></div>
    <div style="margin-top:12px;display:flex;flex-direction:column;gap:4px">
      ${line('Subtotal', money(s.subtotal))}${s.discount > 0 ? line('Discount', '-' + money(s.discount)) : ''}
      ${line('Tax', money(s.tax))}${line('Total', money(s.total), 'total')}
      ${s.redeem_value > 0 ? line(`Paid with points (${s.points_redeemed})`, money(s.redeem_value)) : ''}
      ${s.method === 'cash' ? line('Cash tendered', money(s.tendered)) + line('Change', money(s.change_due)) : s.method !== 'loyalty' ? line('Charged to ' + s.method, money(s.total - s.redeem_value)) : ''}
    </div>
    ${s.note ? `<p class="muted" style="margin-top:10px">Note: ${esc(s.note)}</p>` : ''}
    <div class="modal-foot">
      ${s.status === 'completed' && API.can('sales') ? '<button class="btn danger" data-void>Void sale</button>' : ''}
      <button class="btn" data-print>Print receipt</button><button class="btn primary" data-close>Close</button>
    </div>`, 'wide');
  el.querySelector('[data-print]').onclick = () => window.open(`/receipt.html?id=${s.id}`, 'sp_receipt', 'popup,width=420,height=720');
  const v = el.querySelector('[data-void]');
  if (v) v.onclick = async () => {
    if (!await confirmBox(`Void ${s.receipt_no}?`, 'Stock goes back to inventory, any loyalty points are reversed, and the sale is excluded from reports. This cannot be undone.', 'Void sale')) return;
    if (await attempt(() => API.post(`/sales/${s.id}/void`), 'Sale voided')) { close(); onChange?.(); }
  };
}
