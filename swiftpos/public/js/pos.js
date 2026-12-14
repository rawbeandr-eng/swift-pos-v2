API.require('pos');
let REG = localStorage.getItem('sp_register') || '1';
let products = [], categories = [], settings = {}, cart = [], cat = 'All', method = 'cash', customer = null, redeemPts = 0;
let ageCheck = null;                 // { min, method } once the cashier has checked ID for this sale
let shift = null, lastClosing = null;
let lastSaleId = Number(localStorage.getItem('sp_last_sale')) || null;
const holdKey = () => 'sp_holds_' + REG;
let holds = JSON.parse(localStorage.getItem(holdKey()) || '[]');
const socket = io({ auth: { token: API.token } });
const loyaltyOn = () => settings.loyalty_enabled === '1';
const pointValue = () => Number(settings.point_value) || 0;
const minRedeem = () => Number(settings.min_redeem) || 0;

$('who').textContent = API.user.name;
$('btn-admin').hidden = !API.canAny(ADMIN_PERMS);
$('reg-label').textContent = 'Register ' + REG;
socket.on('connect', () => { $('conn').textContent = 'Live'; $('conn').style.color = 'var(--green)'; broadcast(); });
socket.on('disconnect', () => { $('conn').textContent = 'Offline'; $('conn').style.color = 'var(--red)'; });
socket.on('shift:changed', e => { if (String(e.register) === String(REG)) attempt(loadShift); });

async function load() {
  await attempt(async () => {
    [products, categories, settings] = await Promise.all([API.get('/products'), API.get('/categories'), API.get('/settings')]);
    window.CUR = settings.currency || '$';
    renderCats(); renderGrid(); renderCart(); renderHoldCount();
    await loadShift();
  });
}
const catAge = name => categories.find(c => c.name === name)?.min_age || 0;

// ---------- Catalog ----------
function filtered() {
  const q = $('search').value.trim().toLowerCase();
  return products.filter(p => (cat === 'All' || p.category === cat) &&
    (!q || p.name.toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q)));
}
function renderCats() {
  const names = [...new Set([...categories.map(c => c.name), ...products.map(p => p.category)])].sort((a, b) => a.localeCompare(b));
  if (cat !== 'All' && !names.includes(cat)) cat = 'All';
  $('cat').innerHTML = `<option value="All">All categories</option>` + names.map(n => {
    const a = catAge(n);
    return `<option value="${esc(n)}" ${n === cat ? 'selected' : ''}>${esc(n)}${a ? ` (${a}+ ID check)` : ''}</option>`;
  }).join('');
  const a = cat === 'All' ? 0 : catAge(cat);
  $('cat-note').hidden = !a;
  if (a) $('cat-note').textContent = `Age-restricted: customer must be ${a}+. Check ID.`;
}
function renderGrid() {
  const list = filtered();
  const customTile = `<button class="pcard custom" data-custom><span class="e" aria-hidden="true">＋</span><span class="n">Custom item</span>
    <span class="s">${cat === 'All' ? 'Any category' : 'in ' + esc(cat)}</span></button>`;
  $('grid').innerHTML = customTile + list.map(p => `
    <button class="pcard" data-id="${p.id}" style="position:relative">
      ${p.age_min ? `<span class="age-badge">${p.age_min}+</span>` : ''}
      ${p.image ? `<img class="img" src="/uploads/${encodeURIComponent(p.image)}" alt="" loading="lazy">` : `<span class="e" aria-hidden="true">${esc(p.emoji || '📦')}</span>`}
      <span class="n">${esc(p.name)}</span>
      <span class="p">${money(p.price)}</span>
      <span class="s ${p.stock <= p.low_stock ? 'low' : ''}">${p.stock} in stock</span>
    </button>`).join('') + (list.length ? '' : `<div class="empty" style="grid-column:1/-1">No products match. Use Custom item to ring it up.</div>`);
}
$('cat').onchange = () => { cat = $('cat').value; renderCats(); renderGrid(); if (cat !== 'All' && catAge(cat)) toast(`${cat} is age-restricted (${catAge(cat)}+). You'll be asked to check ID.`); };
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

// ---------- Age verification ----------
const ageFromDob = dob => { const d = new Date(dob), n = new Date(); let a = n.getFullYear() - d.getFullYear(); if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--; return a; };
const cartAge = () => Math.max(0, ...cart.map(i => i.age_min || 0));
// Resolves true once the cashier has verified the customer is at least `min`. Nothing is stored except that the check happened.
async function ageGate(min) {
  if (ageCheck && ageCheck.min >= min) return true;
  const v = await formModal(`Check ID: customer must be ${min}+`, [
    { type: 'note', html: `<strong style="color:var(--orange)">Stop and verify age before continuing.</strong><br>Ask for a valid photo ID. This item can only be sold to customers aged ${min} or over.` },
    { k: 'dob', label: 'Date of birth on ID (optional, not saved)', type: 'date' },
    { k: 'ok', label: `I checked ID and the customer is ${min} or older`, type: 'checkbox' },
  ], {}, 'Age verified');
  if (!v) return false;
  if (v.dob) {
    const age = ageFromDob(v.dob);
    if (age < min) { showModal(`<h2>Can't sell this item</h2><p>The date of birth entered makes the customer ${age}. They must be ${min} or older. Do not complete this sale of restricted items.</p><div class="modal-foot"><button class="btn primary" data-close>OK</button></div>`); return false; }
    ageCheck = { min, method: 'dob' };
    return true;
  }
  if (!v.ok) { toast('Tick the box once you have checked ID.', 'e'); return false; }
  ageCheck = { min, method: 'id' };
  return true;
}

// ---------- Custom items ----------
async function customItem() {
  const canSave = API.can('products');
  const defCat = cat === 'All' ? (categories[0]?.name || 'General') : cat;
  const v = await formModal('Custom item', [
    { k: 'name', label: 'Description', required: true, value: 'Custom item' },
    { k: 'price', label: 'Price', type: 'number', step: '0.01', min: '0.01', required: true, inputmode: 'decimal' },
    { k: 'qty', label: 'Quantity', type: 'number', value: 1, min: '0.001', step: 'any' },
    { k: 'category', label: 'Category', type: 'select', value: defCat, options: [...new Set([defCat, ...categories.map(c => c.name)])].map(n => [n, n + (catAge(n) ? ` (${catAge(n)}+ ID check)` : '')]) },
    { k: 'taxable', label: 'Taxable', type: 'checkbox', value: 1 },
    ...(canSave ? [
      { k: 'save', label: 'Also save as a product so it can be scanned next time', type: 'checkbox' },
      { k: 'sku', label: 'SKU / barcode (when saving)', autocomplete: 'off' },
      { k: 'stock', label: 'Stock on hand (when saving)', type: 'number', step: 'any', value: 0 },
      { k: 'image', label: 'Product image (when saving)', type: 'image' },
    ] : []),
  ], {}, 'Add to sale');
  if (!v) return;
  const qty = Number(v.qty) || 1, a = catAge(v.category);
  if (a && !await ageGate(a)) return;
  if (v.save) {
    let p = await attempt(() => API.post('/products', { name: v.name, sku: v.sku, category: v.category, price: v.price, stock: v.stock, taxable: v.taxable }));
    if (!p) return;
    if (v.image) p = (await attempt(() => { const fd = new FormData(); fd.append('image', v.image); return API.post(`/products/${p.id}/image`, fd); })) || p;
    p.age_min = a; products.push(p); renderCats(); renderGrid();
    toast(`${p.name} saved to ${p.category}`, 's');
    return addProduct(p, qty, true);
  }
  cart.push({ key: 'c' + Date.now(), product_id: null, name: v.name || 'Custom item', price: r2(v.price), taxable: v.taxable ? 1 : 0,
    category: v.category, emoji: '🏷️', qty, age_min: a });
  renderCart();
}

// ---------- Cart ----------
async function addProduct(p, qty = 1, ageDone = false) {
  if (!p) return;
  if (p.age_min && !ageDone && !await ageGate(p.age_min)) return toast(`${p.name} was not added: age not verified.`);
  const line = cart.find(i => i.product_id === p.id);
  if (line) line.qty += qty;
  else cart.push({ key: 'p' + p.id, product_id: p.id, name: p.name, price: p.price, taxable: p.taxable, emoji: p.emoji, image: p.image, qty, age_min: p.age_min || 0 });
  if (p.stock - (line ? line.qty : qty) < 0) toast(`${p.name}: stock count is now below zero. Recount when you can.`, 'e');
  renderCart();
}

function totals() {
  const subtotal = r2(cart.reduce((a, i) => a + r2(i.qty * i.price), 0));
  const dv = Number($('disc-v').value) || 0;
  const discount = r2(Math.min(Math.max($('disc-t').value === 'fixed' ? dv : subtotal * dv / 100, 0), subtotal));
  const taxable = cart.filter(i => i.taxable).reduce((a, i) => a + i.qty * i.price, 0);
  const tax = r2(taxable * (subtotal ? 1 - discount / subtotal : 0) * (Number(settings.tax_rate) || 0) / 100);
  const total = r2(subtotal - discount + tax);
  const redeemValue = r2(Math.min(redeemPts * pointValue(), total));   // points pay toward the total, after tax
  return { subtotal, discount, tax, total, redeemValue, due: r2(total - redeemValue) };
}

function renderCart() {
  $('count').textContent = cart.reduce((a, i) => a + i.qty, 0);
  $('cart').innerHTML = cart.length ? cart.map((i, idx) => `
    <div class="ci">
      <div class="row" style="flex-wrap:nowrap;min-width:0">${thumb(i, 32)}<div style="min-width:0"><div class="n">${esc(i.name)}${i.age_min ? ` <span class="tag warn">${i.age_min}+</span>` : ''}</div><div class="u num">${money(i.price)} each${i.product_id ? '' : ' (custom)'}</div></div></div>
      <div class="qty"><button data-q="${idx}" data-d="-1" aria-label="Decrease">−</button><span>${i.qty}</span><button data-q="${idx}" data-d="1" aria-label="Increase">+</button></div>
      <strong class="num">${money(i.qty * i.price)}</strong>
    </div>`).join('') : `<div class="empty">Scan or tap a product to start a sale.</div>`;
  const t = totals();
  $('t-sub').textContent = money(t.subtotal);
  $('t-disc').textContent = '-' + money(t.discount);
  $('t-tax-l').textContent = `${settings.tax_label || 'Tax'} (${settings.tax_rate || 0}%)`;
  $('t-tax').textContent = money(t.tax);
  $('t-total').textContent = money(t.total);
  $('t-redeem-row').hidden = $('t-due-row').hidden = !t.redeemValue;
  $('t-redeem-l').textContent = `Paid with points (${redeemPts})`;
  $('t-redeem').textContent = '-' + money(t.redeemValue);
  $('t-due').textContent = money(t.due);
  $('btn-pay').disabled = !cart.length;
  broadcast();
}
$('cart').onclick = e => {
  const b = e.target.closest('[data-q]');
  if (!b) return;
  const i = cart[b.dataset.q];
  i.qty += Number(b.dataset.d);
  if (i.qty <= 0) cart.splice(b.dataset.q, 1);
  if (!cartAge()) ageCheck = null;
  renderCart();
};
$('disc-v').oninput = $('disc-t').onchange = renderCart;
$('btn-void').onclick = () => { const i = cart.pop(); if (i) { toast(`Removed ${i.name}`); if (!cartAge()) ageCheck = null; renderCart(); } };
$('btn-clear').onclick = async () => { if ((cart.length || customer) && await confirmBox('Clear this sale?', 'All items and the selected customer will be removed.', 'Clear sale')) resetSale(); };
function resetSale() { cart = []; redeemPts = 0; ageCheck = null; $('disc-v').value = ''; $('note').value = ''; setCustomer(null, false); renderCart(); $('search').focus(); }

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
    $('cust-x').onclick = () => { setCustomer(null); if (!$('pay').hidden) setMethod(method === 'loyalty' ? 'loyalty' : method); };
  }
  if (render) renderCart();
}
function openCustomerPicker() {
  const { close } = showModal(`<h2>Find or register a customer</h2>
    <input class="inp" id="cq" type="search" placeholder="Name, phone or email" autocomplete="off">
    <div class="list" id="clist"><p class="muted">Loading…</p></div>
    <div class="modal-foot"><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="cnew">Register new customer</button></div>`);
  let found = [], timer;
  const picked = c => { setCustomer(c); close(); if (!$('pay').hidden) setMethod(method); };
  const search = async () => {
    found = await API.get('/customers?limit=12&q=' + encodeURIComponent($('cq').value.trim()));
    $('clist').innerHTML = found.length ? found.map(c => `<button data-id="${c.id}"><strong>${esc(c.name)}</strong>
        <span class="muted"> ${esc(c.phone || '')} ${esc(c.email || '')}</span>${loyaltyOn() ? `<span class="pts" style="float:right;color:#b991ff">${c.points} pts</span>` : ''}
        <div class="muted" style="font-size:12px">${c.visits} visit${c.visits === 1 ? '' : 's'}, ${money(c.total_spent)} spent</div></button>`).join('')
      : '<p class="muted">No customers found. Register them as new.</p>';
  };
  $('cq').oninput = () => { clearTimeout(timer); timer = setTimeout(() => attempt(search), 250); };
  $('cq').onkeydown = e => { if (e.key === 'Enter' && found.length === 1) picked(found[0]); };
  $('clist').onclick = e => { const b = e.target.closest('[data-id]'); if (b) picked(found.find(c => c.id === Number(b.dataset.id))); };
  $('cnew').onclick = async () => {
    const q = $('cq').value.trim(); close();
    const c = await registerCustomer(/\d{3}/.test(q) ? { phone: q } : { name: q });
    if (c) { setCustomer(c); if (!$('pay').hidden) setMethod(method); }
  };
  $('cq').focus();
  attempt(search);
}
async function registerCustomer(prefill = {}) {
  const v = await formModal('Register customer', [
    { k: 'name', label: 'Full name', required: true }, { k: 'phone', label: 'Phone', type: 'tel', inputmode: 'tel' },
    { k: 'email', label: 'Email', type: 'email' }, { k: 'birthday', label: 'Birthday (optional)', type: 'date' },
    { k: 'pin', label: 'Loyalty PIN, 4 to 8 digits (optional; the customer enters it to spend points)', type: 'password', inputmode: 'numeric', pattern: '\\d{4,8}', autocomplete: 'new-password' },
    { k: 'notes', label: 'Notes', type: 'textarea' },
  ], prefill, 'Register customer');
  return v && attempt(() => API.post('/customers', v), `${v.name} registered`);
}
async function customerHistory(id) {
  const d = await attempt(() => API.get('/customers/' + id));
  if (!d) return;
  const c = d.customer;
  const { el } = showModal(`<h2>${esc(c.name)}</h2>
    <div class="kv"><div><small>Points</small><b>${c.points}</b><small>worth ${money(c.points * pointValue())}</small></div><div><small>Visits</small><b>${c.visits}</b></div>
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
const holdCurrent = () => holds.push({ at: new Date().toISOString(), cart, note: $('note').value, customer, ageCheck });
$('btn-hold').onclick = () => {
  if (!cart.length) return toast('Nothing to hold yet.');
  holdCurrent(); saveHolds(); resetSale(); toast('Sale held', 's');
};
$('btn-holds').onclick = async () => {
  if (!holds.length) return toast('No held sales on this register.');
  const opts = holds.map((h, i) => [i, `${new Date(h.at).toLocaleTimeString()}${h.customer ? ', ' + h.customer.name : ''}: ${h.cart.length} lines, ${money(h.cart.reduce((a, x) => a + x.qty * x.price, 0))}`]);
  const v = await formModal('Resume a held sale', [{ k: 'i', label: 'Held sale', type: 'select', options: opts }], {}, 'Resume');
  if (!v) return;
  if (cart.length) { holdCurrent(); toast('Current sale was held so nothing is lost.'); }
  const h = holds.splice(Number(v.i), 1)[0];
  cart = h.cart; $('note').value = h.note || ''; ageCheck = h.ageCheck || null;
  setCustomer(h.customer || null, false);
  saveHolds(); renderCart();
};

// ---------- Payment ----------
const maxRedeem = () => {
  if (!customer || !loyaltyOn() || !pointValue()) return 0;
  return Math.max(0, Math.min(customer.points, Math.floor(totals().total / pointValue() + 1e-9)));
};
const loyaltyReady = () => customer && loyaltyOn() && customer.points >= minRedeem() && maxRedeem() > 0;
const restMethod = () => $('rest-method').value;
// What the customer actually pays with once points are applied.
function effectiveMethod() {
  if (method !== 'loyalty') return method;
  return totals().due > 0.004 || !redeemPts ? restMethod() : 'loyalty';
}

function updatePay() {
  const t = totals(), eff = effectiveMethod();
  $('pay-total').textContent = money(t.due);
  const dueNow = t.due;
  const notes = [...new Set([dueNow, Math.ceil(dueNow), Math.ceil(dueNow / 5) * 5, Math.ceil(dueNow / 10) * 10, Math.ceil(dueNow / 20) * 20, 50, 100])]
    .filter(n => n >= dueNow && n > 0).slice(0, 6);
  $('quick').innerHTML = notes.map(n => `<button class="btn sm" data-amt="${n}">${n === dueNow ? 'Exact' : money(n)}</button>`).join('');
  if (eff === 'cash') $('tendered').value = dueNow.toFixed(2);
  $('cash-box').hidden = eff !== 'cash';
  $('card-box').hidden = !(eff === 'card' || eff === 'mobile');
  $('card-box').textContent = `Run ${money(dueNow)} on the ${eff === 'mobile' ? 'mobile payment terminal' : 'card terminal'}, then complete the sale here.`;
  $('rest-wrap').hidden = !(method === 'loyalty' && redeemPts > 0 && dueNow > 0.004);
  $('rest-amt').textContent = money(dueNow);
  $('pay-ok').textContent = eff === 'loyalty' ? 'Pay with points' : 'Complete sale';
  calcChange();
}

function renderLoyaltyBox() {
  $('loyalty-box').hidden = method !== 'loyalty';
  if (method !== 'loyalty') return;
  const body = $('loy-body');
  if (!loyaltyOn()) { $('loy-customer').innerHTML = '<p class="muted">Loyalty points are turned off in Settings.</p>'; body.hidden = true; return; }
  if (!customer) {
    $('loy-customer').innerHTML = `<p style="margin-bottom:10px">Link this purchase to a loyalty customer to pay with points.</p><button class="btn primary" id="loy-link">Find or register customer</button>`;
    $('loy-link').onclick = openCustomerPicker; body.hidden = true; return;
  }
  $('loy-customer').innerHTML = `<div class="row"><strong class="grow">${esc(customer.name)}</strong><span class="pts" style="color:#b991ff;font-family:var(--fm);font-weight:600">${customer.points} pts (${money(customer.points * pointValue())})</span></div>`;
  if (!loyaltyReady()) {
    body.hidden = true;
    $('loy-customer').innerHTML += `<p class="muted" style="margin-top:8px">${customer.points < minRedeem() ? `Needs at least ${minRedeem()} points to pay with points. ${esc(customer.name.split(' ')[0])} has ${customer.points}.` : 'There is nothing to pay with points on this sale.'} Choose another payment method.</p>`;
    return;
  }
  body.hidden = false;
  $('loy-hint').textContent = `${settings.redeem_points} points = ${money(settings.redeem_dollars)}. Minimum ${minRedeem()}, up to ${maxRedeem()} on this sale.`;
  // Authorization: PIN if they have one, otherwise last 4 of their phone, otherwise cashier confirms identity.
  const input = $('loy-auth'); input.value = ''; $('loy-staff-ok').checked = false;
  const mode = customer.has_pin ? 'pin' : customer.phone ? 'phone' : 'staff';
  $('loy-auth-wrap').dataset.mode = mode;
  input.hidden = mode === 'staff'; $('loy-staff').hidden = mode !== 'staff';
  input.type = mode === 'pin' ? 'password' : 'text'; input.maxLength = mode === 'pin' ? 8 : 4;
  $('loy-auth-label').textContent = mode === 'pin' ? `Authorize: ${customer.name.split(' ')[0]} enters their loyalty PIN`
    : mode === 'phone' ? 'Authorize: last 4 digits of the phone number on file' : 'Authorize: no PIN or phone on file';
}

function openPay() {
  if (!cart.length) return;
  if (settings.require_shift === '1' && !shift) return startShift().then(ok => ok && openPay());
  const need = cartAge();
  if (need && !(ageCheck && ageCheck.min >= need)) return ageGate(need).then(ok => ok && openPay());
  $('pay').hidden = false;
  setMethod('cash');
  $('tendered').select();
}
function setMethod(m) {
  method = m;
  if (m !== 'loyalty') redeemPts = 0;
  document.querySelectorAll('.method').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  if (m === 'loyalty' && loyaltyReady()) { redeemPts = Math.min(Number($('redeem').value) || maxRedeem(), maxRedeem()); $('redeem').value = redeemPts; }
  renderLoyaltyBox(); renderCart(); updatePay();
}
function calcChange() { $('change').textContent = money(Math.max(0, (Number($('tendered').value) || 0) - totals().due)); }
document.querySelectorAll('.method').forEach(b => { b.onclick = () => setMethod(b.dataset.m); });
$('redeem').oninput = () => {
  const n = Math.max(0, Math.floor(Number($('redeem').value) || 0));
  redeemPts = Math.min(n, maxRedeem());
  renderCart(); updatePay();
};
$('redeem-max').onclick = () => { $('redeem').value = maxRedeem(); $('redeem').oninput(); };
$('rest-method').onchange = updatePay;
$('quick').onclick = e => { const b = e.target.closest('[data-amt]'); if (b) { $('tendered').value = Number(b.dataset.amt).toFixed(2); calcChange(); } };
$('tendered').oninput = calcChange;
$('tendered').onkeydown = e => { if (e.key === 'Enter') completeSale(); };
function closePay() { $('pay').hidden = true; redeemPts = 0; method = 'cash'; renderCart(); }
$('pay-cancel').onclick = closePay;
$('btn-pay').onclick = openPay;
$('pay-ok').onclick = completeSale;

async function completeSale() {
  let redeem_auth;
  if (method === 'loyalty') {
    if (!redeemPts) return toast('Enter how many points to use, or pick another payment method.', 'e');
    if (redeemPts < minRedeem()) return toast(`Use at least ${minRedeem()} points.`, 'e');
    const mode = $('loy-auth-wrap').dataset.mode, val = $('loy-auth').value.trim();
    if (mode === 'staff') redeem_auth = { type: 'staff', value: $('loy-staff-ok').checked };
    else redeem_auth = { type: mode, value: val };
    if (mode !== 'staff' && !val) { $('loy-auth').focus(); return toast(mode === 'pin' ? "Enter the customer's loyalty PIN." : 'Enter the last 4 digits of their phone number.', 'e'); }
    if (mode === 'staff' && !redeem_auth.value) return toast("Tick the box to confirm you've checked the customer's identity.", 'e');
  }
  const eff = effectiveMethod();
  $('pay-ok').disabled = true;
  const need = cartAge();
  const res = await attempt(() => API.post('/sales', {
    register: REG, method: eff, note: $('note').value, customer_id: customer?.id,
    redeem_points: method === 'loyalty' ? redeemPts : 0, redeem_auth,
    age_verified: need > 0 && !!ageCheck && ageCheck.min >= need, age_method: ageCheck?.method,
    tendered: eff === 'cash' ? Number($('tendered').value) : undefined,
    discount: { type: $('disc-t').value, value: Number($('disc-v').value) || 0 },
    items: cart.map(i => (i.product_id ? { product_id: i.product_id, qty: i.qty } : { name: i.name, price: i.price, qty: i.qty, category: i.category, taxable: !!i.taxable })),
  }));
  $('pay-ok').disabled = false;
  if (!res) return;
  $('pay').hidden = true;
  lastSaleId = res.sale.id; localStorage.setItem('sp_last_sale', lastSaleId);
  res.items.forEach(i => { const p = products.find(x => x.id === i.product_id); if (p) p.stock -= i.qty; });
  resetSale(); renderGrid(); attempt(loadShift);
  if (res.drawer?.error) toast('Sale saved, but the cash drawer did not open: ' + res.drawer.error, 'e');
  else if (res.drawer?.skipped && !res.drawer.quiet) toast('Cash drawer not opened: ' + res.drawer.reason, 'e');
  if (settings.auto_print === '1') return printReceipt(lastSaleId);
  const pts = res.customer ? ` ${esc(res.customer.name)} ${res.sale.points_redeemed ? `used ${res.sale.points_redeemed} points and ` : ''}earned ${res.sale.points_earned} (balance ${res.customer.points}).` : '';
  const headline = res.sale.method === 'loyalty' ? 'Paid in full with points' : res.sale.method === 'cash' ? `Change due ${money(res.sale.change_due)}` : 'Payment complete';
  const v = await formModal(headline, [{ type: 'note', html: `Sale ${esc(res.sale.receipt_no)} is complete.${pts}` }], {}, 'Print receipt');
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

// ---------- Shifts ----------
async function loadShift() {
  const r = await API.get('/shifts/current?register=' + encodeURIComponent(REG));
  shift = r.shift; lastClosing = r.last;
  $('shift-chip').textContent = shift ? `Shift open since ${new Date(shift.opened_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (${shift.user_name})` : 'No shift open';
  $('shift-chip').style.color = shift ? 'var(--green)' : 'var(--orange)';
  $('btn-shift').textContent = shift ? 'End shift' : 'Start shift';
  $('btn-shift').classList.toggle('primary', !shift);
  $('btn-cashio').hidden = !shift;
}
async function startShift() {
  const last = lastClosing?.counted_cash;
  const v = await formModal(`Start shift on register ${REG}`, [
    { type: 'note', html: `Count the cash in the drawer and enter it as the <strong>starting balance</strong>.${last != null ? ` The last shift closed with ${money(last)} counted.` : ''}` },
    { k: 'opening_cash', label: 'Starting cash in drawer', type: 'number', step: '0.01', min: '0', required: true, inputmode: 'decimal', value: last ?? settings.default_float ?? 100 },
    { k: 'note', label: 'Note (optional)', placeholder: 'e.g. float from safe' },
  ], {}, 'Start shift');
  if (!v) return false;
  const r = await attempt(() => API.post('/shifts/open', { register: REG, opening_cash: v.opening_cash, note: v.note }), 'Shift started');
  if (!r) return false;
  if (r.drawer?.error) toast('Shift started, but the drawer did not open: ' + r.drawer.error, 'e');
  await loadShift();
  return true;
}
async function cashInOut() {
  const v = await formModal('Cash in / out of the drawer', [
    { k: 'type', label: 'Type', type: 'select', options: [['out', 'Paid out / cash drop (money leaves the drawer)'], ['in', 'Paid in (money added to the drawer)']] },
    { k: 'amount', label: 'Amount', type: 'number', step: '0.01', min: '0.01', required: true, inputmode: 'decimal' },
    { k: 'reason', label: 'Reason', required: true, placeholder: 'e.g. Bank drop, change from safe' },
  ], {}, 'Record');
  if (v) { const r = await attempt(() => API.post(`/shifts/${shift.id}/movements`, v), 'Recorded'); if (r?.drawer?.error) toast('Recorded, but the drawer did not open: ' + r.drawer.error, 'e'); }
}
async function endShift() {
  if (cart.length) return toast('Finish or clear the current sale before ending the shift.', 'e');
  const sum = await attempt(() => API.get(`/shifts/${shift.id}/summary`));
  if (!sum) return;
  const c = sum.cash, t = sum.totals;
  const { el, close } = showModal(`<h2>End shift on register ${esc(REG)}</h2>
    <div class="kv"><div><small>Sales</small><b>${t.count}</b></div><div><small>Net sales</small><b class="num">${money(t.net)}</b></div>
      <div><small>Paid by card/mobile</small><b class="num">${money(sum.byMethod.filter(x => !['cash', 'loyalty points'].includes(x.method)).reduce((a, x) => a + x.total, 0))}</b></div>
      <div><small>Voided</small><b>${t.voidCount}</b></div></div>
    <div class="panel" style="margin-bottom:12px"><h3>Cash in the drawer</h3>
      ${[['Starting balance', money(c.opening)], ['+ Cash sales', money(c.cashSales)], ['+ Paid in', money(c.paidIn)], ['- Paid out / drops', money(c.paidOut)]].map(([k, v]) => `<div class="line"><span>${k}</span><span class="num">${v}</span></div>`).join('')}
      <div class="line" style="color:var(--text);font-weight:700;border-top:1px solid var(--line);margin-top:6px;padding-top:6px"><span>Expected in drawer</span><span class="num" id="es-exp">${money(c.expected)}</span></div></div>
    <label class="field"><span>Cash counted in the drawer now</span><input class="inp num" id="es-count" type="number" step="0.01" min="0" style="font-size:22px" inputmode="decimal" autofocus></label>
    <div id="es-var" class="muted" style="margin:-4px 0 10px">Enter the counted amount to see over/short.</div>
    <label class="field"><span>Note (optional)</span><input class="inp" id="es-note" placeholder="e.g. $5 short, customer refund"></label>
    ${settings.drawer_port ? '<label class="check"><input type="checkbox" id="es-open"> Open the drawer so I can count it</label>' : ''}
    <div class="modal-foot"><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="es-ok">Close shift</button></div>`);
  const count = el.querySelector('#es-count');
  count.oninput = () => {
    const n = Number(count.value), box = el.querySelector('#es-var');
    if (count.value === '') { box.textContent = 'Enter the counted amount to see over/short.'; box.style.color = ''; return; }
    const d = r2(n - c.expected);
    box.textContent = d === 0 ? 'Balanced. The drawer matches the sales.' : d > 0 ? `Over by ${money(d)}` : `Short by ${money(-d)}`;
    box.style.color = d === 0 ? 'var(--green)' : 'var(--red)';
  };
  el.querySelector('#es-open')?.addEventListener('change', e => { if (e.target.checked) attempt(() => API.post('/drawer/open', { register: REG, reason: 'Count drawer (end shift)' })); });
  el.querySelector('#es-ok').onclick = async () => {
    if (count.value === '') return toast('Enter the cash you counted.', 'e');
    if (!await confirmBox('Close this shift?', 'Sales on this register will need a new shift to continue.', 'Close shift')) return;
    const done = await attempt(() => API.post(`/shifts/${shift.id}/close`, { counted_cash: Number(count.value), note: el.querySelector('#es-note').value }));
    if (!done) return;
    close(); shiftClosed(done); loadShift();
  };
  count.focus();
}
function shiftClosed(d) {
  const sh = d.shift, v = d.cash.variance;
  const { el } = showModal(`<h2>Shift closed</h2>
    <div class="kv"><div><small>Expected</small><b class="num">${money(d.cash.expected)}</b></div><div><small>Counted</small><b class="num">${money(d.cash.counted)}</b></div>
      <div><small>Over / short</small><b style="color:${v === 0 ? 'var(--green)' : 'var(--red)'}">${v === 0 ? 'Balanced' : (v > 0 ? 'Over ' : 'Short ') + money(Math.abs(v))}</b></div></div>
    <p class="muted" style="margin-bottom:14px">${d.totals.count} sales, ${money(d.totals.net)} net.</p>
    <div class="row"><button class="btn primary" id="dl-shift">Download shift report (PDF)</button>
      ${API.can('reports') ? '<button class="btn" id="dl-day">Download full day report (PDF)</button>' : ''}</div>
    <div class="modal-foot"><button class="btn" data-close>Done</button></div>`);
  el.querySelector('#dl-shift').onclick = () => attempt(() => downloadFile(`/shifts/${sh.id}/report.pdf`, `shift-${sh.id}-report.pdf`), 'Report downloaded');
  el.querySelector('#dl-day')?.addEventListener('click', () => attempt(() => downloadFile(`/reports/day.pdf?${dayRange(sh.opened_at)}`, 'day-report.pdf'), 'Report downloaded'));
}
$('btn-shift').onclick = () => (shift ? endShift() : startShift());
$('btn-cashio').onclick = cashInOut;

// ---------- Misc ----------
$('btn-display').onclick = () => window.open(`/display.html?register=${encodeURIComponent(REG)}`, 'sp_display_' + REG, 'popup,width=1024,height=700');
$('reg-label').onclick = async () => {
  const v = await formModal('Register number for this device', [{ k: 'reg', label: 'Register', value: REG, required: true, pattern: '[A-Za-z0-9-]{1,20}' },
    { type: 'note', html: 'Each register pairs with the customer display opened with the same number, and has its own shift and drawer.' }], {}, 'Save');
  if (!v) return;
  REG = v.reg; localStorage.setItem('sp_register', REG); holds = JSON.parse(localStorage.getItem(holdKey()) || '[]');
  $('reg-label').textContent = 'Register ' + REG; renderHoldCount(); broadcast(); attempt(loadShift);
};
document.addEventListener('keydown', e => {
  if (e.key === 'F2') { e.preventDefault(); $('search').focus(); }
  if (e.key === 'F12') { e.preventDefault(); openPay(); }
  if (e.key === 'Escape' && !$('pay').hidden) closePay();
});

load();
