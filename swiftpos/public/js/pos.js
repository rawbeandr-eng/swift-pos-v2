API.require('pos');
let REG = localStorage.getItem('sp_register') || '1';
let products = [], settings = {}, cart = [], cat = 'All', method = 'cash', customer = null, redeemPts = 0;
let lastSaleId = Number(localStorage.getItem('sp_last_sale')) || null;
const holdKey = () => 'sp_holds_' + REG;
let holds = JSON.parse(localStorage.getItem(holdKey()) || '[]');
const socket = io({ auth: { token: API.token } });
const loyaltyOn = () => settings.loyalty_enabled === '1';
const pointValue = () => Number(settings.point_value) || 0;

$('who').textContent = API.user.name;
$('btn-admin').hidden = !API.canAny(ADMIN_PERMS);
$('reg-label').textContent = 'Register ' + REG;
socket.on('connect', () => { $('conn').textContent = 'Live'; $('conn').style.color = 'var(--green)'; broadcast(); });
socket.on('disconnect', () => { $('conn').textContent = 'Offline'; $('conn').style.color = 'var(--red)'; });

async function load() {
  await attempt(async () => {
    [products, settings] = await Promise.all([API.get('/products'), API.get('/settings')]);
    window.CUR = settings.currency || '$';
    renderCats(); renderGrid(); renderCart(); renderHoldCount();
  });
}
const categories = () => [...new Set(products.map(p => p.category))].sort();

// ---------- Catalog ----------
function filtered() {
  const q = $('search').value.trim().toLowerCase();
  return products.filter(p => (cat === 'All' || p.category === cat) &&
    (!q || p.name.toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q)));
}
function renderCats() {
  $('cats').innerHTML = ['All', ...categories()].map(c => `<button class="cat ${c === cat ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('');
}
function renderGrid() {
  const list = filtered();
  // Every category starts with a Custom item tile for things that aren't in the catalog yet.
  const customTile = `<button class="pcard custom" data-custom><span class="e" aria-hidden="true">＋</span><span class="n">Custom item</span>
    <span class="s">${cat === 'All' ? 'Any category' : 'in ' + esc(cat)}</span></button>`;
  $('grid').innerHTML = customTile + list.map(p => `
    <button class="pcard" data-id="${p.id}">
      ${p.image ? `<img class="img" src="/uploads/${encodeURIComponent(p.image)}" alt="" loading="lazy">` : `<span class="e" aria-hidden="true">${esc(p.emoji || '📦')}</span>`}
      <span class="n">${esc(p.name)}</span>
      <span class="p">${money(p.price)}</span>
      <span class="s ${p.stock <= p.low_stock ? 'low' : ''}">${p.stock} in stock</span>
    </button>`).join('') + (list.length ? '' : `<div class="empty" style="grid-column:1/-1">No products match. Use Custom item to ring it up.</div>`);
}
$('cats').onclick = e => { const b = e.target.closest('.cat'); if (b) { cat = b.dataset.c; renderCats(); renderGrid(); } };
$('grid').onclick = e => {
  const b = e.target.closest('.pcard');
  if (!b) return;
  if (b.hasAttribute('data-custom')) return customItem();
  addProduct(products.find(p => p.id === Number(b.dataset.id)));
};
$('search').oninput = renderGrid;
$('search').onkeydown = e => {
  if (e.key !== 'Enter') return;
  const q = $('search').value.trim();
  if (!q) return;
  const exact = products.find(p => p.sku && p.sku.toLowerCase() === q.toLowerCase());
  const list = filtered();
  const hit = exact || (list.length === 1 ? list[0] : null);
  if (hit) { addProduct(hit); $('search').value = ''; renderGrid(); }
  else toast(list.length ? 'Several matches. Tap the right product.' : `No product with code "${q}". Use Custom item to ring it up.`, 'e');
};

async function customItem() {
  const canSave = API.can('products');
  const defCat = cat === 'All' ? 'General' : cat;
  const v = await formModal('Custom item', [
    { k: 'name', label: 'Description', required: true, value: 'Custom item' },
    { k: 'price', label: 'Price', type: 'number', step: '0.01', min: '0.01', required: true, inputmode: 'decimal' },
    { k: 'qty', label: 'Quantity', type: 'number', value: 1, min: '0.001', step: 'any' },
    { k: 'category', label: 'Category', value: defCat, list: 'cat-options' },
    { type: 'note', html: `<datalist id="cat-options">${categories().map(c => `<option value="${esc(c)}">`).join('')}</datalist>` },
    { k: 'taxable', label: 'Taxable', type: 'checkbox', value: 1 },
    ...(canSave ? [
      { k: 'save', label: 'Also save as a product so it can be scanned next time', type: 'checkbox' },
      { k: 'sku', label: 'SKU / barcode (when saving)', autocomplete: 'off' },
      { k: 'stock', label: 'Stock on hand (when saving)', type: 'number', step: 'any', value: 0 },
      { k: 'image', label: 'Product image (when saving)', type: 'image' },
    ] : []),
  ], {}, 'Add to sale');
  if (!v) return;
  const qty = Number(v.qty) || 1;
  if (v.save) {
    let p = await attempt(() => API.post('/products', { name: v.name, sku: v.sku, category: v.category || defCat, price: v.price, stock: v.stock, taxable: v.taxable }));
    if (!p) return;
    if (v.image) p = (await attempt(() => { const fd = new FormData(); fd.append('image', v.image); return API.post(`/products/${p.id}/image`, fd); })) || p;
    products.push(p); renderCats(); renderGrid();
    toast(`${p.name} saved to ${p.category}`, 's');
    return addProduct(p, qty);
  }
  cart.push({ key: 'c' + Date.now(), product_id: null, name: v.name || 'Custom item', price: r2(v.price), taxable: v.taxable ? 1 : 0,
    category: v.category || defCat, emoji: '🏷️', qty });
  renderCart();
}

// ---------- Cart ----------
function addProduct(p, qty = 1) {
  if (!p) return;
  const line = cart.find(i => i.product_id === p.id);
  if (line) line.qty += qty;
  else cart.push({ key: 'p' + p.id, product_id: p.id, name: p.name, price: p.price, taxable: p.taxable, emoji: p.emoji, image: p.image, qty });
  if (p.stock - (line ? line.qty : qty) < 0) toast(`${p.name}: stock count is now below zero. Recount when you can.`, 'e');
  renderCart();
}

function totals(redeem = redeemPts) {
  const subtotal = r2(cart.reduce((a, i) => a + r2(i.qty * i.price), 0));
  const dv = Number($('disc-v').value) || 0;
  const discount = r2(Math.min(Math.max($('disc-t').value === 'fixed' ? dv : subtotal * dv / 100, 0), subtotal));
  const redeemValue = r2(Math.min(redeem * pointValue(), subtotal - discount));
  const taxable = cart.filter(i => i.taxable).reduce((a, i) => a + i.qty * i.price, 0);
  const tax = r2(taxable * (subtotal ? 1 - (discount + redeemValue) / subtotal : 0) * (Number(settings.tax_rate) || 0) / 100);
  return { subtotal, discount, redeemValue, tax, total: r2(subtotal - discount - redeemValue + tax) };
}

function renderCart() {
  $('count').textContent = cart.reduce((a, i) => a + i.qty, 0);
  $('cart').innerHTML = cart.length ? cart.map((i, idx) => `
    <div class="ci">
      <div class="row" style="flex-wrap:nowrap;min-width:0">${thumb(i, 32)}<div style="min-width:0"><div class="n">${esc(i.name)}</div><div class="u num">${money(i.price)} each${i.product_id ? '' : ' · custom'}</div></div></div>
      <div class="qty"><button data-q="${idx}" data-d="-1" aria-label="Decrease">−</button><span>${i.qty}</span><button data-q="${idx}" data-d="1" aria-label="Increase">+</button></div>
      <strong class="num">${money(i.qty * i.price)}</strong>
    </div>`).join('') : `<div class="empty">Scan or tap a product to start a sale.</div>`;
  const t = totals();
  $('t-sub').textContent = money(t.subtotal);
  $('t-disc').textContent = '-' + money(t.discount);
  $('t-redeem-row').hidden = !t.redeemValue;
  $('t-redeem-l').textContent = `Points redeemed (${redeemPts})`;
  $('t-redeem').textContent = '-' + money(t.redeemValue);
  $('t-tax-l').textContent = `${settings.tax_label || 'Tax'} (${settings.tax_rate || 0}%)`;
  $('t-tax').textContent = money(t.tax);
  $('t-total').textContent = money(t.total);
  $('btn-pay').disabled = !cart.length;
  broadcast();
}
$('cart').onclick = e => {
  const b = e.target.closest('[data-q]');
  if (!b) return;
  const i = cart[b.dataset.q];
  i.qty += Number(b.dataset.d);
  if (i.qty <= 0) cart.splice(b.dataset.q, 1);
  renderCart();
};
$('disc-v').oninput = $('disc-t').onchange = renderCart;
$('btn-void').onclick = () => { const i = cart.pop(); if (i) { toast(`Removed ${i.name}`); renderCart(); } };
$('btn-clear').onclick = async () => { if ((cart.length || customer) && await confirmBox('Clear this sale?', 'All items and the selected customer will be removed.', 'Clear sale')) resetSale(); };
function resetSale() { cart = []; redeemPts = 0; $('disc-v').value = ''; $('note').value = ''; setCustomer(null, false); renderCart(); $('search').focus(); }

// Live sync to the customer-facing display for this register.
function broadcast() {
  const t = totals();
  socket.emit('cart:update', {
    register: REG, currency: window.CUR, taxLabel: `${settings.tax_label || 'Tax'} (${settings.tax_rate || 0}%)`, ...t, redeemPoints: redeemPts,
    customer: customer && { name: customer.name, points: customer.points, loyalty: loyaltyOn() },
    items: cart.map(i => ({ name: i.name, emoji: i.emoji, image: i.image, qty: i.qty, price: i.price, line: r2(i.qty * i.price) })),
  });
}

// ---------- Customers ----------
function setCustomer(c, render = true) {
  customer = c; redeemPts = 0;
  $('cust-chip').hidden = !c;
  $('btn-cust').textContent = c ? 'Change customer' : 'Customer';
  if (c) {
    $('cust-chip').innerHTML = `<span aria-hidden="true">👤</span><div class="grow" style="min-width:0"><strong>${esc(c.name)}</strong>
      <div class="muted" style="font-size:12px">${esc(c.phone || c.email || '')}</div></div>
      ${loyaltyOn() ? `<span class="pts">${c.points} pts</span>` : ''}
      <button class="btn sm" id="cust-hist">History</button><button class="btn sm ghost" id="cust-x" aria-label="Remove customer">✕</button>`;
    $('cust-hist').onclick = () => customerHistory(c.id);
    $('cust-x').onclick = () => setCustomer(null);
  }
  if (render) renderCart();
}
function openCustomerPicker() {
  const { el, close } = showModal(`<h2>Find or register a customer</h2>
    <input class="inp" id="cq" type="search" placeholder="Name, phone or email" autocomplete="off">
    <div class="list" id="clist"><p class="muted">Loading…</p></div>
    <div class="modal-foot"><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="cnew">Register new customer</button></div>`);
  let found = [], timer;
  const search = async () => {
    found = await API.get('/customers?limit=12&q=' + encodeURIComponent($('cq').value.trim()));
    $('clist').innerHTML = found.length ? found.map(c => `<button data-id="${c.id}"><strong>${esc(c.name)}</strong>
        <span class="muted"> ${esc(c.phone || '')} ${esc(c.email || '')}</span>${loyaltyOn() ? `<span class="pts" style="float:right;color:#b991ff">${c.points} pts</span>` : ''}
        <div class="muted" style="font-size:12px">${c.visits} visit${c.visits === 1 ? '' : 's'} · ${money(c.total_spent)} spent</div></button>`).join('')
      : '<p class="muted">No customers found. Register them as new.</p>';
  };
  $('cq').oninput = () => { clearTimeout(timer); timer = setTimeout(() => attempt(search), 250); };
  $('cq').onkeydown = e => { if (e.key === 'Enter' && found.length === 1) { setCustomer(found[0]); close(); } };
  $('clist').onclick = e => { const b = e.target.closest('[data-id]'); if (b) { setCustomer(found.find(c => c.id === Number(b.dataset.id))); close(); } };
  $('cnew').onclick = async () => {
    const q = $('cq').value.trim(); close();
    const c = await registerCustomer(/\d{3}/.test(q) ? { phone: q } : { name: q });
    if (c) setCustomer(c);
  };
  $('cq').focus();
  attempt(search);
}
async function registerCustomer(prefill = {}) {
  const v = await formModal('Register customer', [
    { k: 'name', label: 'Full name', required: true }, { k: 'phone', label: 'Phone', type: 'tel', inputmode: 'tel' },
    { k: 'email', label: 'Email', type: 'email' }, { k: 'birthday', label: 'Birthday (optional)', type: 'date' },
    { k: 'notes', label: 'Notes', type: 'textarea' },
  ], prefill, 'Register customer');
  return v && attempt(() => API.post('/customers', v), `${v.name} registered`);
}
async function customerHistory(id) {
  const d = await attempt(() => API.get('/customers/' + id));
  if (!d) return;
  const c = d.customer;
  const { el } = showModal(`<h2>${esc(c.name)}</h2>
    <div class="kv"><div><small>Points</small><b>${c.points}</b></div><div><small>Visits</small><b>${c.visits}</b></div>
      <div><small>Total spent</small><b class="num">${money(c.total_spent)}</b></div><div><small>Last visit</small><b>${c.last_visit ? new Date(c.last_visit).toLocaleDateString() : '—'}</b></div></div>
    ${d.favorites.length ? `<p class="muted" style="margin-bottom:10px">Buys most: ${d.favorites.map(f => esc(f.name)).join(', ')}</p>` : ''}
    <h3 style="margin-bottom:8px">Purchase history</h3>${txTable(d.sales, 'No purchases yet.')}
    <div class="modal-foot"><button class="btn primary" data-close>Close</button></div>`, 'wide');
  el.onclick = e => { const tr = e.target.closest('tr[data-sale]'); if (tr) openTransaction(Number(tr.dataset.sale)); };
}
$('btn-cust').onclick = openCustomerPicker;

// ---------- Holds (kept on this device) ----------
function saveHolds() { localStorage.setItem(holdKey(), JSON.stringify(holds)); renderHoldCount(); }
function renderHoldCount() { $('hold-count').textContent = holds.length; }
const holdCurrent = () => holds.push({ at: new Date().toISOString(), cart, note: $('note').value, customer });
$('btn-hold').onclick = () => {
  if (!cart.length) return toast('Nothing to hold yet.');
  holdCurrent(); saveHolds(); resetSale(); toast('Sale held', 's');
};
$('btn-holds').onclick = async () => {
  if (!holds.length) return toast('No held sales on this register.');
  const opts = holds.map((h, i) => [i, `${new Date(h.at).toLocaleTimeString()}${h.customer ? ' · ' + h.customer.name : ''}: ${h.cart.length} lines, ${money(h.cart.reduce((a, x) => a + x.qty * x.price, 0))}`]);
  const v = await formModal('Resume a held sale', [{ k: 'i', label: 'Held sale', type: 'select', options: opts }], {}, 'Resume');
  if (!v) return;
  if (cart.length) { holdCurrent(); toast('Current sale was held so nothing is lost.'); }
  const h = holds.splice(Number(v.i), 1)[0];
  cart = h.cart; $('note').value = h.note || '';
  setCustomer(h.customer || null, false);
  saveHolds(); renderCart();
};

// ---------- Payment ----------
function maxRedeem() {
  if (!customer || !loyaltyOn() || !pointValue()) return 0;
  const t = totals(0);
  return Math.min(customer.points, Math.floor((t.subtotal - t.discount) / pointValue()));
}
function updatePay() {
  const { total } = totals();
  $('pay-total').textContent = money(total);
  const notes = [...new Set([total, Math.ceil(total), Math.ceil(total / 5) * 5, Math.ceil(total / 10) * 10, Math.ceil(total / 20) * 20, 50, 100])]
    .filter(n => n >= total).slice(0, 6);
  $('quick').innerHTML = notes.map(n => `<button class="btn sm" data-amt="${n}">${n === total ? 'Exact' : money(n)}</button>`).join('');
  $('tendered').value = total.toFixed(2);
  calcChange();
}
function openPay() {
  if (!cart.length) return;
  redeemPts = 0;
  const min = Number(settings.min_redeem) || 0, max = maxRedeem();
  $('redeem-box').hidden = !(customer && loyaltyOn() && customer.points >= min && max >= min && max > 0);
  if (!$('redeem-box').hidden) {
    $('redeem').value = ''; $('redeem').max = max;
    $('redeem-label').textContent = `Redeem ${customer.name}'s points`;
    $('redeem-hint').textContent = `${customer.points} points available (worth ${money(customer.points * pointValue())}). Minimum ${min}, up to ${max} on this sale.`;
  }
  setMethod('cash');
  updatePay();
  renderCart();
  $('pay').hidden = false;
  $('tendered').select();
}
$('redeem').oninput = () => {
  const n = Math.max(0, Math.floor(Number($('redeem').value) || 0));
  redeemPts = Math.min(n, maxRedeem());
  updatePay(); renderCart();
};
$('redeem-max').onclick = () => { $('redeem').value = maxRedeem(); $('redeem').oninput(); };
function closePay() { $('pay').hidden = true; if (redeemPts) { redeemPts = 0; renderCart(); } }
function setMethod(m) {
  method = m;
  document.querySelectorAll('.method').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  $('cash-box').hidden = m !== 'cash'; $('card-box').hidden = m === 'cash';
}
function calcChange() { $('change').textContent = money(Math.max(0, (Number($('tendered').value) || 0) - totals().total)); }
document.querySelectorAll('.method').forEach(b => { b.onclick = () => setMethod(b.dataset.m); });
$('quick').onclick = e => { const b = e.target.closest('[data-amt]'); if (b) { $('tendered').value = Number(b.dataset.amt).toFixed(2); calcChange(); } };
$('tendered').oninput = calcChange;
$('tendered').onkeydown = e => { if (e.key === 'Enter') completeSale(); };
$('pay-cancel').onclick = closePay;
$('btn-pay').onclick = openPay;
$('pay-ok').onclick = completeSale;

async function completeSale() {
  if (redeemPts && redeemPts < (Number(settings.min_redeem) || 0)) return toast(`Redeem at least ${settings.min_redeem} points, or clear the box.`, 'e');
  $('pay-ok').disabled = true;
  const res = await attempt(() => API.post('/sales', {
    register: REG, method, note: $('note').value, customer_id: customer?.id, redeem_points: redeemPts,
    tendered: method === 'cash' ? Number($('tendered').value) : undefined,
    discount: { type: $('disc-t').value, value: Number($('disc-v').value) || 0 },
    items: cart.map(i => (i.product_id ? { product_id: i.product_id, qty: i.qty } : { name: i.name, price: i.price, qty: i.qty, category: i.category, taxable: !!i.taxable })),
  }));
  $('pay-ok').disabled = false;
  if (!res) return;
  $('pay').hidden = true;
  lastSaleId = res.sale.id; localStorage.setItem('sp_last_sale', lastSaleId);
  res.items.forEach(i => { const p = products.find(x => x.id === i.product_id); if (p) p.stock -= i.qty; });
  resetSale(); renderGrid();
  if (res.drawer?.error) toast('Sale saved, but the cash drawer did not open: ' + res.drawer.error, 'e');
  if (settings.auto_print === '1') return printReceipt(lastSaleId);
  const pts = res.customer ? ` ${esc(res.customer.name)} earned ${res.sale.points_earned} points (balance ${res.customer.points}).` : '';
  const v = await formModal(`Change due ${money(res.sale.change_due)}`, [{ type: 'note', html: `Sale ${esc(res.sale.receipt_no)} is complete.${pts}` }], {}, 'Print receipt');
  if (v) printReceipt(lastSaleId);
}

function printReceipt(id) {
  if (settings.printer_ip) return attempt(() => API.post(`/sales/${id}/print`), 'Sent to receipt printer');
  window.open(`/receipt.html?id=${id}&autoprint=1`, 'sp_receipt', 'popup,width=420,height=720');
}
$('btn-last').onclick = () => (lastSaleId ? window.open(`/receipt.html?id=${lastSaleId}`, 'sp_receipt', 'popup,width=420,height=720') : toast('No sale on this device yet.'));
$('btn-drawer').onclick = async () => {
  const v = await formModal('Open cash drawer', [{ k: 'reason', label: 'Reason (recorded in the drawer log)', type: 'select',
    options: ['No sale', 'Make change', 'Cash drop / pickup', 'Count drawer', 'Refund', 'Other'] }], {}, 'Open drawer');
  if (v) attempt(() => API.post('/drawer/open', { register: REG, reason: v.reason }), 'Drawer opened');
};
$('btn-tx').onclick = () => window.open('/transactions.html', 'sp_tx', 'popup,width=1200,height=800');

// ---------- Misc ----------
$('btn-display').onclick = () => window.open(`/display.html?register=${encodeURIComponent(REG)}`, 'sp_display_' + REG, 'popup,width=1024,height=700');
$('reg-label').onclick = async () => {
  const v = await formModal('Register number for this device', [{ k: 'reg', label: 'Register', value: REG, required: true, pattern: '[A-Za-z0-9-]{1,20}' },
    { type: 'note', html: 'Each register pairs with the customer display opened with the same number.' }], {}, 'Save');
  if (!v) return;
  REG = v.reg; localStorage.setItem('sp_register', REG); holds = JSON.parse(localStorage.getItem(holdKey()) || '[]');
  $('reg-label').textContent = 'Register ' + REG; renderHoldCount(); broadcast();
};
document.addEventListener('keydown', e => {
  if (e.key === 'F2') { e.preventDefault(); $('search').focus(); }
  if (e.key === 'F12') { e.preventDefault(); openPay(); }
  if (e.key === 'Escape' && !$('pay').hidden) closePay();
});

load();
