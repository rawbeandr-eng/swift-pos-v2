API.require(...ADMIN_PERMS);
let settings = {}, current = '';
const socket = io({ auth: { token: API.token } });
$('who').textContent = API.user.name;
$('btn-pos').hidden = !API.can('pos');

const SECTIONS = [
  ['dashboard', 'Dashboard', ['reports'], dashboard],
  ['transactions', 'Transactions', ['sales', 'reports'], v => mountTransactions(v, { title: 'Transactions', range: 'week' })],
  ['customers', 'Customers & loyalty', ['customers'], customersView],
  ['products', 'Products & inventory', ['products'], productsView],
  ['categories', 'Categories & age limits', ['products'], categoriesView],
  ['shifts', 'Shifts & reports', ['reports'], shiftsView],
  ['employees', 'Employees & roles', ['users'], employees],
  ['time', 'Time & payroll', ['timeclock'], timeView],
  ['media', 'Display slideshow', ['media'], mediaView],
  ['settings', 'Settings', ['settings'], settingsView],
  ['account', 'My account', [], account],
].filter(s => !s[2].length || API.canAny(s[2]));

$('side').innerHTML = SECTIONS.map(s => `<button data-s="${s[0]}">${s[1]}</button>`).join('');
$('side').onclick = e => { const b = e.target.closest('button'); if (b) location.hash = b.dataset.s; };
window.onhashchange = route;
async function route() {
  const sec = SECTIONS.find(s => s[0] === location.hash.slice(1)) || SECTIONS[0];
  current = sec[0];
  document.querySelectorAll('.side button').forEach(b => b.classList.toggle('on', b.dataset.s === current));
  $('view').innerHTML = '<p class="muted">Loading…</p>';
  await attempt(() => sec[3]($('view')));
}
socket.on('sale:new', s => {
  toast(`New sale ${s.receipt_no}: ${money(s.total)} by ${s.cashier}`, 's');
  if (current === 'dashboard') route();
});

// ---------- Shared bits ----------
// headers: strings; prefix "r:" for right-aligned numeric columns
function tbl(headers, rows, empty = 'Nothing here yet.') {
  const th = headers.map(h => h.startsWith('r:') ? `<th class="r">${h.slice(2)}</th>` : `<th>${h}</th>`).join('');
  const body = rows.length ? rows.map(r => `<tr>${r.map((c, i) => `<td class="${headers[i]?.startsWith('r:') ? 'r num' : ''}">${c}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${headers.length}" class="muted">${empty}</td></tr>`;
  return `<div class="tbl-wrap"><table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}
const stat = (k, v, sub = '') => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="muted">${sub}</div></div>`;
const statusTag = s => `<span class="tag ${s === 'completed' ? 'ok' : 'bad'}">${s}</span>`;
const openReceipt = id => window.open(`/receipt.html?id=${id}`, 'sp_receipt', 'popup,width=420,height=720');

// ---------- Dashboard ----------
async function dashboard(v) {
  v.innerHTML = `<div class="row"><h1 class="grow">Dashboard</h1>${rangeCtl('dr')}</div><div id="dash"></div>`;
  const load = async () => {
    const [r, recent] = await Promise.all([API.get('/reports/summary?' + rangeQS('dr')), API.get('/sales?limit=10&' + rangeQS('dr'))]);
    const t = r.totals;
    $('dash').innerHTML = `
      <div class="stats">
        ${stat('Net sales', money(t.total), `${t.count} completed sale${t.count === 1 ? '' : 's'}`)}
        ${stat('Average sale', money(t.count ? t.total / t.count : 0))}
        ${stat('Tax collected', money(t.tax))}
        ${stat('Discounts given', money(t.discount))}
        ${stat('Low-stock items', r.lowStock.length, 'At or below alert level')}
        ${stat('Loyalty customers', r.customers.shoppers, `${r.customers.earned} pts earned, ${r.customers.redeemed} redeemed`)}
      </div>
      <div class="cols" style="margin-top:16px">
        <div><h3 style="margin-bottom:8px">Top products</h3>${tbl(['Product', 'r:Qty', 'r:Revenue'], r.top.map(p => [esc(p.name), p.qty, money(p.revenue)]), 'No sales in this period.')}</div>
        <div><h3 style="margin-bottom:8px">By payment method</h3>${tbl(['Method', 'r:Sales', 'r:Total'], r.byMethod.map(m => [esc(m.method), m.count, money(m.total)]), 'No sales in this period.')}
          <h3 style="margin:16px 0 8px">By cashier</h3>${tbl(['Cashier', 'r:Sales', 'r:Total'], r.byCashier.map(c => [esc(c.cashier), c.count, money(c.total)]), 'No sales in this period.')}</div>
        <div><h3 style="margin-bottom:8px">Low stock</h3>${tbl(['Product', 'r:On hand', 'r:Alert at'], r.lowStock.map(p => [`${thumb(p, 28)} ${esc(p.name)}`, p.stock, p.low_stock]), 'Everything is stocked above its alert level.')}</div>
      </div>
      <h3>Recent sales</h3>
      <div id="recent">${txTable(recent, 'No sales in this period.')}</div>`;
    $('recent').onclick = e => { const tr = e.target.closest('tr[data-sale]'); if (tr) openTransaction(Number(tr.dataset.sale), load); };
  };
  wireRange('dr', load);
  await load();
}

// ---------- Products ----------
const PRODUCT_FIELDS = [
  { k: 'name', label: 'Name', required: true }, { k: 'sku', label: 'SKU / barcode' },
  { k: 'price', label: 'Price', type: 'number', step: '0.01', min: '0', required: true }, { k: 'cost', label: 'Cost (optional)', type: 'number', step: '0.01', min: '0' },
  { k: 'stock', label: 'Stock on hand', type: 'number', step: 'any', value: 0 }, { k: 'low_stock', label: 'Low-stock alert at', type: 'number', step: 'any', value: 5 },
  { k: 'image', label: 'Product image (PNG, JPG or WebP, shows on the register and customer display)', type: 'image' },
  { k: 'emoji', label: 'Icon when there is no image (emoji)', value: '📦' }, { k: 'taxable', label: 'Taxable', type: 'checkbox', value: 1 }, { k: 'active', label: 'Available for sale', type: 'checkbox', value: 1 },
];
// The category field is a dropdown of existing categories, with a box to create a new one on the fly.
const productFormFields = cats => [
  PRODUCT_FIELDS[0], PRODUCT_FIELDS[1],
  { k: 'category', label: 'Category', type: 'select', options: cats.map(c => [c.name, c.name + (c.min_age ? ` (${c.min_age}+ ID check)` : '')]) },
  { k: 'new_category', label: 'Or create a new category (leave blank to use the one above)', placeholder: 'e.g. Alcohol' },
  ...PRODUCT_FIELDS.slice(2),
  { k: 'min_age', label: 'Minimum age for this item only (0 = follow its category)', type: 'number', min: '0', step: '1', value: 0 },
];
async function productsView(v) {
  v.innerHTML = `<div class="row"><h1 class="grow">Products & inventory</h1><select class="inp" id="pcat" style="width:auto"></select><input class="inp" id="pq" placeholder="Search name, SKU or category" style="width:240px">
    <button class="btn sm" id="pimp">Import CSV</button><button class="btn sm" id="pexp">Export CSV</button><button class="btn primary sm" id="padd">Add product</button></div>
    <input type="file" id="pfile" accept=".csv,text/csv" hidden><div id="plist"></div>`;
  let rows = [];
  const draw = () => {
    const q = $('pq').value.toLowerCase(), c = $('pcat').value;
    $('padd').textContent = c ? `Add product to ${c}` : 'Add product';
    $('plist').innerHTML = tbl(['Product', 'SKU', 'Category', 'r:Price', 'r:Stock', 'Status', ''], rows
      .filter(p => (!c || p.category === c) && (!q || [p.name, p.sku, p.category].some(x => (x || '').toLowerCase().includes(q))))
      .map(p => [`${thumb(p, 36)} ${esc(p.name)}`, `<span class="num">${esc(p.sku || '')}</span>`, esc(p.category), money(p.price), p.stock,
        !p.active ? '<span class="tag">Hidden</span>' : p.stock <= 0 ? '<span class="tag bad">Out</span>' : p.stock <= p.low_stock ? '<span class="tag warn">Low</span>' : '<span class="tag ok">OK</span>',
        `<button class="btn sm" onclick="editProduct(${p.id})">Edit</button> <button class="btn sm danger" onclick="delProduct(${p.id})">Delete</button>`]),
      'No products yet. Add one or import a CSV.');
  };
  const load = async () => {
    rows = await API.get('/products?all=1');
    const cur = $('pcat').value;
    $('pcat').innerHTML = '<option value="">All categories</option>' + [...new Set(rows.map(p => p.category))].sort().map(c => `<option ${c === cur ? 'selected' : ''}>${esc(c)}</option>`).join('');
    draw();
  };
  $('pcat').onchange = draw;
  window.editProduct = async id => {
    const p = rows.find(x => x.id === id);
    const cats = await API.get('/categories');
    if (!cats.length) cats.push({ name: 'General', min_age: 0 });
    const val = await formModal(p ? 'Edit product' : 'Add product', productFormFields(cats), p || { category: $('pcat').value || cats[0].name });
    if (!val) return;
    const { image, image__remove, ...fields } = val;
    const saved = await attempt(() => (p ? API.put('/products/' + id, fields) : API.post('/products', fields)));
    if (!saved) return;
    if (image) { const fd = new FormData(); fd.append('image', image); await attempt(() => API.post(`/products/${saved.id}/image`, fd)); }
    else if (image__remove) await attempt(() => API.del(`/products/${saved.id}/image`));
    toast(p ? 'Product saved' : 'Product added', 's');
    load();
  };
  window.delProduct = async id => {
    if (!await confirmBox('Delete this product?', 'Past receipts keep the item name. To stop selling it but keep it on file, edit it and untick "Available for sale".', 'Delete')) return;
    await attempt(() => API.del('/products/' + id), 'Product deleted'); load();
  };
  $('padd').onclick = () => window.editProduct(null);
  $('pq').oninput = draw;
  $('pexp').onclick = () => downloadCsv('products.csv', [['name', 'sku', 'category', 'price', 'cost', 'stock', 'low_stock', 'taxable', 'emoji', 'active'],
    ...rows.map(p => [p.name, p.sku, p.category, p.price, p.cost, p.stock, p.low_stock, p.taxable, p.emoji, p.active])]);
  $('pimp').onclick = () => $('pfile').click();
  $('pfile').onchange = async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const [head, ...data] = parseCsv(await file.text());
    const keys = head.map(h => h.trim().toLowerCase());
    if (!keys.includes('name') || !keys.includes('price')) return toast('The CSV needs at least "name" and "price" columns (export first to see the format).', 'e');
    const r = await attempt(() => API.post('/products/import', { rows: data.map(row => Object.fromEntries(keys.map((k, i) => [k, row[i]]))) }));
    if (r) { toast(`Imported: ${r.added} added, ${r.updated} updated by SKU`, 's'); load(); }
  };
  await load();
}

// ---------- Customers & loyalty ----------
const CUSTOMER_FIELDS = [
  { k: 'name', label: 'Full name', required: true }, { k: 'phone', label: 'Phone', type: 'tel' }, { k: 'email', label: 'Email', type: 'email' },
  { k: 'birthday', label: 'Birthday', type: 'date' },
  { k: 'pin', label: 'Loyalty PIN, 4 to 8 digits (the customer enters it to spend points)', type: 'password', inputmode: 'numeric', pattern: '\\d{4,8}', autocomplete: 'new-password' },
  { k: 'notes', label: 'Notes', type: 'textarea' },
];
async function customersView(v) {
  v.innerHTML = `<div class="row"><h1 class="grow">Customers & loyalty</h1><input class="inp" id="cq" type="search" placeholder="Search name, phone or email" style="width:240px">
    <button class="btn sm" id="cx">Export CSV</button><button class="btn primary sm" id="cadd">Register customer</button></div>
    <p class="muted">${settings.loyalty_enabled === '1'
      ? `Customers earn ${esc(settings.points_per_unit)} point(s) per ${esc(settings.currency)}1 spent. Each point is worth ${money(settings.point_value)}; minimum redemption ${esc(settings.min_redeem)} points. Change this in Settings → Loyalty.`
      : 'Loyalty points are turned off. Turn them on in Settings → Loyalty.'}</p>
    <div id="clist"></div>`;
  let rows = [], timer;
  const load = async () => {
    rows = await API.get('/customers?limit=2000&q=' + encodeURIComponent($('cq').value.trim()));
    $('clist').innerHTML = `<div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th class="r">Points</th><th class="r">Visits</th><th class="r">Total spent</th><th>Last visit</th></tr></thead><tbody>
      ${rows.length ? rows.map(c => `<tr class="click" data-c="${c.id}" tabindex="0"><td><strong>${esc(c.name)}</strong></td><td>${esc(c.phone || '')}</td><td>${esc(c.email || '')}</td>
        <td class="r num">${c.points}</td><td class="r num">${c.visits}</td><td class="r num">${money(c.total_spent)}</td><td>${c.last_visit ? new Date(c.last_visit).toLocaleDateString() : '—'}</td></tr>`).join('')
      : '<tr><td colspan="7" class="muted">No customers yet. Register one here or from the register.</td></tr>'}</tbody></table></div>`;
  };
  $('clist').onclick = e => { const tr = e.target.closest('tr[data-c]'); if (tr) customerProfile(Number(tr.dataset.c), load); };
  $('clist').onkeydown = e => { if (e.key === 'Enter') e.target.closest('tr[data-c]')?.click(); };
  $('cq').oninput = () => { clearTimeout(timer); timer = setTimeout(() => attempt(load), 250); };
  $('cadd').onclick = async () => {
    const val = await formModal('Register customer', [...CUSTOMER_FIELDS, { k: 'welcome_points', label: 'Welcome bonus points (optional)', type: 'number', min: '0', step: '1', value: 0 }], {}, 'Register customer');
    if (val && await attempt(() => API.post('/customers', val), `${val.name} registered`)) load();
  };
  $('cx').onclick = () => downloadCsv('customers.csv', [['Name', 'Phone', 'Email', 'Birthday', 'Points', 'Visits', 'Total spent', 'Last visit', 'Joined', 'Notes'],
    ...rows.map(c => [c.name, c.phone, c.email, c.birthday, c.points, c.visits, c.total_spent, c.last_visit, c.created_at, c.notes])]);
  await load();
}
async function customerProfile(id, onChange) {
  const d = await attempt(() => API.get('/customers/' + id));
  if (!d) return;
  const c = d.customer;
  const { el, close } = showModal(`
    <div class="row"><h2 class="grow" style="margin:0">${esc(c.name)}</h2><button class="btn sm" data-edit>Edit</button><button class="btn sm danger" data-del>Delete</button></div>
    <p class="muted" style="margin:6px 0 14px">${[c.phone, c.email, c.birthday && 'Birthday ' + c.birthday, 'Customer since ' + (c.created_at ? new Date(c.created_at).toLocaleDateString() : '—')].filter(Boolean).map(esc).join(' · ')}</p>
    ${c.notes ? `<p style="margin-bottom:14px">${esc(c.notes)}</p>` : ''}
    <div class="kv"><div><small>Points balance</small><b>${c.points}</b><small>worth ${money(c.points * (Number(settings.point_value) || 0))}</small></div>
      <div><small>Visits</small><b>${c.visits}</b></div><div><small>Total spent</small><b class="num">${money(c.total_spent)}</b></div>
      <div><small>Average spend</small><b class="num">${money(c.visits ? c.total_spent / c.visits : 0)}</b></div>
      <div><small>Last visit</small><b>${c.last_visit ? new Date(c.last_visit).toLocaleDateString() : '—'}</b></div>
      <div><small>Loyalty PIN</small><b>${c.has_pin ? 'Set' : 'Not set'}</b></div></div>
    ${d.favorites.length ? `<p class="muted" style="margin-bottom:14px">Favorite items: ${d.favorites.map(f => `${esc(f.name)} (${f.qty})`).join(', ')}</p>` : ''}
    <div class="split">
      <div><h3 style="margin-bottom:8px">Purchase history</h3><div id="ph">${txTable(d.sales, 'No purchases yet.')}</div></div>
      <div><div class="row" style="margin-bottom:8px"><h3 class="grow">Points history</h3><button class="btn sm primary" data-pts>Add or remove points</button></div>
        ${tbl(['Date', 'Reason', 'r:Change', 'r:Balance'], d.ledger.map(l => [new Date(l.created_at).toLocaleDateString(), esc(l.reason) + (l.user_name ? `<div class="muted" style="font-size:11px">by ${esc(l.user_name)}</div>` : ''),
          `<span style="color:${l.change > 0 ? 'var(--green)' : 'var(--red)'}">${l.change > 0 ? '+' : ''}${l.change}</span>`, l.balance]), 'No points activity yet.')}</div>
    </div>
    <div class="modal-foot"><button class="btn primary" data-close>Close</button></div>`, 'wide');
  const reopen = () => { close(); onChange?.(); customerProfile(id, onChange); };
  el.querySelector('#ph').onclick = e => { const tr = e.target.closest('tr[data-sale]'); if (tr) openTransaction(Number(tr.dataset.sale), reopen); };
  el.querySelector('[data-pts]').onclick = async () => {
    const val = await formModal(`Adjust points for ${c.name}`, [
      { k: 'change', label: `Points to add (use a minus sign to remove). Current balance: ${c.points}`, type: 'number', step: '1', required: true },
      { k: 'reason', label: 'Reason', required: true, placeholder: 'e.g. Birthday bonus, complaint goodwill, correction' }], {}, 'Apply');
    if (val && await attempt(() => API.post(`/customers/${id}/points`, val), 'Points updated')) reopen();
  };
  el.querySelector('[data-edit]').onclick = async () => {
    const fields = c.has_pin ? [...CUSTOMER_FIELDS, { k: 'remove_pin', label: 'Remove their loyalty PIN', type: 'checkbox' }] : CUSTOMER_FIELDS;
    const val = await formModal('Edit customer', fields.map(f => (f.k === 'pin' && c.has_pin ? { ...f, label: 'New loyalty PIN (leave blank to keep the current one)' } : f)), { ...c, pin: '' });
    if (!val) return;
    if (val.remove_pin) val.pin = ''; else if (!val.pin) delete val.pin;
    if (await attempt(() => API.put('/customers/' + id, val), 'Customer saved')) reopen();
  };
  el.querySelector('[data-del]').onclick = async () => {
    if (!await confirmBox(`Delete ${c.name}?`, 'Their points history is removed. Past receipts keep the name but are no longer linked to a profile.', 'Delete customer')) return;
    if (await attempt(() => API.del('/customers/' + id), 'Customer deleted')) { close(); onChange?.(); }
  };
}

// ---------- Employees & roles ----------
async function employees(v) {
  v.innerHTML = `<div class="row"><h1 class="grow">Employees & roles</h1><button class="btn primary sm" id="uadd">Add employee</button></div>
    <div id="ulist"></div><div class="row"><h2 class="grow" style="font-size:18px">Roles & permissions</h2><button class="btn sm" id="radd">Add role</button></div><div id="rlist" class="cols"></div>`;
  let users = [], roleData = { roles: [], permissions: [] };
  const roleOpts = () => roleData.roles.map(r => r.name);
  const load = async () => {
    [users, roleData] = await Promise.all([API.get('/users'), API.get('/roles')]);
    $('ulist').innerHTML = tbl(['Name', 'Username', 'Role', 'r:Hourly rate', 'PIN', 'Status', ''], users.map(u => [
      esc(u.name) + (u.id === API.user.id ? ' <span class="muted">(you)</span>' : ''), esc(u.username), esc(u.role), money(u.hourly_rate),
      u.has_pin ? '<span class="tag ok">Set</span>' : '<span class="tag">None</span>',
      u.active ? (u.must_change ? '<span class="tag warn">Must change password</span>' : '<span class="tag ok">Active</span>') : '<span class="tag bad">Inactive</span>',
      `<button class="btn sm" onclick="editUser(${u.id})">Edit</button> <button class="btn sm" onclick="resetPw(${u.id})">Reset password</button>
       <button class="btn sm" onclick="setPin(${u.id})">Set PIN</button> <button class="btn sm danger" onclick="delUser(${u.id})">Delete</button>`]));
    $('rlist').innerHTML = roleData.roles.map(r => `
      <form class="panel" data-role="${esc(r.name)}"><h3>${esc(r.name)}</h3>
        ${roleData.permissions.map(p => `<label class="check"><input type="checkbox" value="${p}" ${r.permissions.includes(p) ? 'checked' : ''} ${r.name === 'admin' ? 'disabled' : ''}> ${PERM_LABELS[p] || p}</label>`).join('')}
        ${r.name === 'admin' ? '<p class="muted">Admins always have every permission.</p>' : `<div class="row"><button class="btn sm primary">Save permissions</button>${['manager', 'cashier'].includes(r.name) ? '' : `<button type="button" class="btn sm danger" data-del>Delete role</button>`}</div>`}
      </form>`).join('');
    $('rlist').querySelectorAll('form').forEach(f => {
      const name = f.dataset.role;
      f.onsubmit = async e => { e.preventDefault(); await attempt(() => API.put('/roles/' + name, { permissions: [...f.querySelectorAll('input:checked')].map(c => c.value) }), 'Permissions saved'); };
      const del = f.querySelector('[data-del]');
      if (del) del.onclick = async () => { if (await confirmBox(`Delete role "${name}"?`)) { await attempt(() => API.del('/roles/' + name), 'Role deleted'); load(); } };
    });
  };
  $('uadd').onclick = async () => {
    const val = await formModal('Add employee', [
      { k: 'name', label: 'Full name', required: true }, { k: 'username', label: 'Username', required: true, autocomplete: 'off' },
      { k: 'password', label: 'Temporary password (6+ characters)', type: 'password', required: true, autocomplete: 'new-password' },
      { k: 'role', label: 'Role', type: 'select', options: roleOpts(), value: 'cashier' },
      { k: 'pin', label: 'Time-clock PIN (4–8 digits, optional)', inputmode: 'numeric', pattern: '\\d{4,8}', autocomplete: 'off' },
      { k: 'hourly_rate', label: 'Hourly rate', type: 'number', step: '0.01', min: '0', value: 0 },
      { type: 'note', html: 'They will be asked to choose their own password at first sign-in.' },
    ], {}, 'Add employee');
    if (val && await attempt(() => API.post('/users', val), 'Employee added')) load();
  };
  window.editUser = async id => {
    const u = users.find(x => x.id === id);
    const val = await formModal('Edit ' + u.name, [
      { k: 'name', label: 'Full name', required: true }, { k: 'role', label: 'Role', type: 'select', options: roleOpts() },
      { k: 'hourly_rate', label: 'Hourly rate', type: 'number', step: '0.01', min: '0' }, { k: 'active', label: 'Active (can sign in and clock in)', type: 'checkbox' },
    ], u);
    if (val && await attempt(() => API.put('/users/' + id, val), 'Employee saved')) load();
  };
  window.resetPw = async id => {
    const val = await formModal('Reset password', [{ k: 'password', label: 'New temporary password (6+ characters)', type: 'password', required: true, autocomplete: 'new-password' },
      { type: 'note', html: 'They must change it at next sign-in.' }], {}, 'Reset password');
    if (val) await attempt(() => API.put('/users/' + id, val), 'Password reset');
  };
  window.setPin = async id => {
    const val = await formModal('Set time-clock PIN', [{ k: 'pin', label: 'PIN (4–8 digits). Leave blank to remove.', inputmode: 'numeric', pattern: '\\d{4,8}', autocomplete: 'off' }], {}, 'Save PIN');
    if (val && await attempt(() => API.put('/users/' + id, { pin: val.pin }), val.pin ? 'PIN saved' : 'PIN removed')) load();
  };
  window.delUser = async id => {
    if (await confirmBox('Delete this employee?', 'Employees with time-clock history can only be deactivated.', 'Delete')) { await attempt(() => API.del('/users/' + id), 'Employee deleted'); load(); }
  };
  $('radd').onclick = async () => {
    const val = await formModal('Add role', [{ k: 'name', label: 'Role name', required: true }, { k: 'permissions', label: 'Permissions', type: 'checks', options: roleData.permissions }], { permissions: ['pos'] }, 'Add role');
    if (val && await attempt(() => API.post('/roles', val), 'Role added')) load();
  };
  await load();
}
const PERM_LABELS = { pos: 'Use the register, look up transactions, register customers', products: 'Manage products & stock', sales: 'View and void sales',
  customers: 'Manage customers & adjust loyalty points', reports: 'View dashboard & reports',
  users: 'Manage employees, roles & passwords', timeclock: 'Edit time entries & run payroll', media: 'Manage display slideshow', settings: 'Change store settings & backups' };

// ---------- Time & payroll ----------
async function timeView(v) {
  v.innerHTML = `<div class="row"><h1 class="grow">Time & payroll</h1>${rangeCtl('tr', 'week')}<button class="btn sm" id="tx">Export payroll CSV</button><button class="btn sm primary" id="tadd">Add entry</button></div>
    <div id="pay"></div><h3>Time entries</h3><div id="entries"></div>
    <p class="muted">Overtime is paid at 1.5× for hours over ${esc(settings.overtime_after || 40)} per week (Monday–Sunday). Run payroll on whole weeks for accurate overtime. Breaks: clock out and back in.</p>`;
  let payroll = [], entries = [], users = [];
  const load = async () => {
    [payroll, entries, users] = await Promise.all([API.get('/timeclock/payroll?' + rangeQS('tr')), API.get('/timeclock/entries?' + rangeQS('tr')), API.get('/users')]);
    $('pay').innerHTML = tbl(['Employee', 'r:Shifts', 'r:Hours', 'r:Regular', 'r:Overtime', 'r:Rate', 'r:Gross pay'], payroll.map(p => [
      esc(p.name) + (p.open ? ' <span class="tag warn">On the clock</span>' : ''), p.shifts, p.hours.toFixed(2), p.regular.toFixed(2), p.overtime.toFixed(2), money(p.rate), `<strong>${money(p.pay)}</strong>`]),
      'No time recorded in this period.');
    $('entries').innerHTML = tbl(['Employee', 'Clock in', 'Clock out', 'r:Duration', ''], entries.map(e => [esc(e.name), dt(e.clock_in),
      e.clock_out ? dt(e.clock_out) : '<span class="tag warn">On the clock</span>', hm((new Date(e.clock_out || Date.now()) - new Date(e.clock_in)) / 60000),
      `<button class="btn sm" onclick="editEntry(${e.id})">Edit</button> <button class="btn sm danger" onclick="delEntry(${e.id})">Delete</button>`]), 'No entries in this period.');
  };
  const entryForm = (title, e = {}) => formModal(title, [
    ...(e.id ? [] : [{ k: 'user_id', label: 'Employee', type: 'select', options: users.filter(u => u.active).map(u => [u.id, u.name]) }]),
    { k: 'clock_in', label: 'Clock in', type: 'datetime-local', required: true }, { k: 'clock_out', label: 'Clock out (blank = still on the clock)', type: 'datetime-local' },
  ], { clock_in: toLocalInput(e.clock_in), clock_out: toLocalInput(e.clock_out) });
  window.editEntry = async id => {
    const e = entries.find(x => x.id === id), val = await entryForm('Edit time entry: ' + e.name, e);
    if (val && await attempt(() => API.put('/timeclock/entries/' + id, { clock_in: fromLocalInput(val.clock_in), clock_out: fromLocalInput(val.clock_out) }), 'Entry saved')) load();
  };
  window.delEntry = async id => { if (await confirmBox('Delete this time entry?')) { await attempt(() => API.del('/timeclock/entries/' + id), 'Entry deleted'); load(); } };
  $('tadd').onclick = async () => {
    const val = await entryForm('Add time entry');
    if (val && await attempt(() => API.post('/timeclock/entries', { user_id: val.user_id, clock_in: fromLocalInput(val.clock_in), clock_out: fromLocalInput(val.clock_out) }), 'Entry added')) load();
  };
  $('tx').onclick = () => downloadCsv('payroll.csv', [['Employee', 'Shifts', 'Hours', 'Regular', 'Overtime', 'Rate', 'Gross pay'],
    ...payroll.map(p => [p.name, p.shifts, p.hours, p.regular, p.overtime, p.rate, p.pay])]);
  wireRange('tr', load);
  await load();
}

// ---------- Display slideshow ----------
async function mediaView(v) {
  v.innerHTML = `<div class="row"><h1 class="grow">Display slideshow</h1><a class="btn sm" href="/display.html" target="_blank">Preview display</a></div>
    <form class="panel row" id="mup"><input type="file" class="inp grow" name="files" accept="image/*,video/*" multiple required>
      <label class="row muted">Seconds per image <input class="inp" name="duration" type="number" min="0" value="0" style="width:80px"></label>
      <button class="btn primary">Upload</button></form>
    <p class="muted">Shown full-screen on customer displays whenever the cart is empty. Use landscape images (1920×1080 works well) or short MP4/WebM videos. 0 seconds uses the default from Settings; videos play to the end.</p>
    <div class="thumbs" id="mlist"></div>`;
  const load = async () => {
    const list = await API.get('/media');
    $('mlist').innerHTML = list.length ? list.map(m => `
      <div class="thumb">${m.mime.startsWith('video/') ? `<video src="/uploads/${encodeURIComponent(m.filename)}" muted preload="metadata"></video>` : `<img src="/uploads/${encodeURIComponent(m.filename)}" alt="">`}
        <div class="meta"><span title="${esc(m.original)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(m.original)}</span>
          <div class="row"><label>Order <input class="inp" type="number" value="${m.sort}" data-f="sort" data-id="${m.id}" style="width:64px;padding:4px 6px"></label>
            <label>Secs <input class="inp" type="number" min="0" value="${m.duration}" data-f="duration" data-id="${m.id}" style="width:64px;padding:4px 6px"></label></div>
          <div class="row"><label class="check" style="margin:0"><input type="checkbox" ${m.active ? 'checked' : ''} data-f="active" data-id="${m.id}"> Showing</label>
            <button class="btn sm danger" style="margin-left:auto" onclick="delMedia(${m.id})">Delete</button></div></div></div>`).join('')
      : '<p class="muted">No slides yet. Displays show the store name and welcome message until you upload some.</p>';
  };
  $('mlist').onchange = e => {
    const el = e.target.closest('[data-f]');
    if (el) attempt(() => API.put('/media/' + el.dataset.id, { [el.dataset.f]: el.type === 'checkbox' ? el.checked : Number(el.value) }), 'Slide updated');
  };
  window.delMedia = async id => { if (await confirmBox('Delete this slide?')) { await attempt(() => API.del('/media/' + id), 'Slide deleted'); load(); } };
  $('mup').onsubmit = async e => {
    e.preventDefault();
    const r = await attempt(() => API.post('/media', new FormData(e.target)));
    if (r) { toast(`${r.added} slide${r.added === 1 ? '' : 's'} uploaded`, 's'); e.target.reset(); load(); }
  };
  await load();
}

// ---------- Settings ----------
const SETTINGS_PANELS = [
  ['Store', [{ k: 'store_name', label: 'Store name' }, { k: 'store_address', label: 'Address' }, { k: 'store_phone', label: 'Phone' }, { k: 'currency', label: 'Currency symbol' }]],
  ['Tax', [{ k: 'tax_label', label: 'Tax name on receipts' }, { k: 'tax_rate', label: 'Tax rate (%)', type: 'number', step: '0.001', min: '0' },
    { type: 'note', html: 'Products marked non-taxable are excluded. Discounts reduce the taxable amount proportionally.' }]],
  ['Receipt', [{ k: 'receipt_header', label: 'Message at the top', type: 'textarea' }, { k: 'receipt_footer', label: 'Footer / return policy', type: 'textarea' },
    { k: 'receipt_width', label: 'Paper width', type: 'select', options: [['80', '80 mm (48 characters)'], ['58', '58 mm (32 characters)']] },
    { k: 'receipt_font', label: 'Preview font size (px)', type: 'number', min: '8' },
    { k: 'receipt_code', label: 'Code for returns lookup', type: 'select', options: [['qrcode', 'QR code'], ['code128', 'Barcode (Code 128)'], ['none', 'None']] },
    { type: 'note', html: 'Choose which parts print in “Receipt layout” below.' }]],
  ['Loyalty', [{ k: 'loyalty_enabled', label: 'Customers earn points and can pay with them', type: 'checkbox' },
    { k: 'points_per_unit', label: 'Earning: points awarded for every 1.00 of currency paid', type: 'number', min: '0', step: '0.01' },
    { k: 'redeem_points', label: 'Spending: this many points…', type: 'number', min: '1', step: '1' },
    { k: 'redeem_dollars', label: '…are worth this much money', type: 'number', min: '0.01', step: '0.01' },
    { k: 'min_redeem', label: 'Minimum points a customer must use at once', type: 'number', min: '0', step: '1' },
    { type: 'note', html: '<strong id="loy-example"></strong><br>Points are earned on what the customer actually pays (after discounts, tax and any points used). Spending points always needs the customer\'s PIN, the last 4 digits of their phone, or the cashier confirming identity.' }]],
  ['Printing', [{ k: 'printer_ip', label: 'Network thermal printer IP (blank = use print dialog)', placeholder: '192.168.1.50' },
    { k: 'printer_port', label: 'Printer port', type: 'number' }, { k: 'auto_print', label: 'Print automatically after every sale', type: 'checkbox' },
    { k: 'open_drawer', label: 'Also open a drawer plugged into the network receipt printer on cash sales', type: 'checkbox' }, { k: 'desktop_printer', label: 'Desktop app: printer for silent printing (blank = system default)' }]],
  ['Cash drawer', [{ k: 'drawer_port', label: 'Drawer port (USB serial, e.g. COM3)', list: 'drawer-ports', placeholder: 'COM3' },
    { type: 'note', html: '<datalist id="drawer-ports"></datalist><span id="drawer-found">Looking for serial ports…</span>' },
    { k: 'drawer_when', label: 'Open the drawer', type: 'select', options: [['all', 'After every sale'], ['cash', 'After cash sales only'], ['off', 'Never automatically (button only)']] },
    { k: 'drawer_register', label: 'Register number this drawer is attached to', placeholder: '1' },
    { k: 'drawer_baud', label: 'Baud rate', type: 'select', options: ['9600', '19200', '38400', '57600', '115200', '4800', '2400'] },
    { k: 'drawer_signal', label: 'How the drawer is triggered', type: 'select', options: [['bytes', 'Send open command (most drawers)'], ['dtr', 'Pulse DTR line'], ['rts', 'Pulse RTS line'], ['both', 'Pulse DTR + RTS']] },
    { k: 'drawer_command', label: 'Open command (hex bytes, used with "Send open command")', placeholder: '1B 70 00 19 FA' },
    { type: 'note', html: '<button type="button" class="btn sm" id="drawer-test">Test drawer now</button> <span id="drawer-result" class="muted"></span>' }]],
  ['Customer display', [{ k: 'display_welcome', label: 'Welcome text (shown when there are no slides)' }, { k: 'display_thanks', label: 'Thank-you message after a sale' },
    { k: 'slide_seconds', label: 'Default seconds per image', type: 'number', min: '2' }]],
  ['Payroll', [{ k: 'overtime_after', label: 'Overtime after this many hours per week', type: 'number', min: '0', step: '0.5' }]],
  ['Shifts', [{ k: 'require_shift', label: 'Cashiers must start a shift before taking payments', type: 'checkbox' },
    { k: 'default_float', label: 'Suggested starting cash', type: 'number', min: '0', step: '0.01' },
    { k: 'shift_kick', label: 'Open the cash drawer when a shift starts and for cash in/out', type: 'checkbox' }]],
];
async function settingsView(v) {
  settings = await API.get('/settings');
  const info = await API.get('/public/info');
  v.innerHTML = `<h1>Settings</h1><div class="cols">${SETTINGS_PANELS.map(([title, fields], i) => `
    <form class="panel" data-i="${i}"><h3>${title}</h3>${fields.map(f => fieldHtml(f, settings[f.k])).join('')}
      ${title === 'Receipt' ? `<div class="field"><span>Logo (PNG prints best)</span><div class="row">${settings.receipt_logo ? `<img src="/uploads/${encodeURIComponent(settings.receipt_logo)}" alt="Current logo" style="max-height:48px;background:#fff;padding:4px;border-radius:6px">` : ''}<input type="file" id="logo" accept="image/png,image/jpeg" class="inp grow"></div></div>` : ''}
      <button class="btn primary">Save ${title.toLowerCase()} settings</button></form>`).join('')}
    <form class="panel" id="layout" style="grid-column:1/-1"><h3>Receipt layout</h3>
      <div class="split"><div>
        <p class="muted" style="margin-bottom:10px">Tick what prints on every receipt. The preview updates as you go and matches the thermal printout.</p>
        <div class="toggles">${RECEIPT_ELEMENTS.map(([k, l]) => `<label class="check"><input type="checkbox" name="${k}" ${settings[k] !== '0' ? 'checked' : ''}> ${l}</label>`).join('')}</div>
        <div class="row" style="margin-top:10px"><button type="button" class="btn sm" data-all="1">Show all</button><button type="button" class="btn sm" data-all="0">Minimal</button>
          <span class="grow"></span><button class="btn primary">Save receipt layout</button></div>
      </div><div class="receipt-preview"><div id="rprev" class="paper w80"></div></div></div>
    </form>
    <div class="panel"><h3>Connect other devices</h3>
      <p class="muted" style="margin-bottom:10px">Open these on tablets or PCs on the same Wi-Fi/network:</p>
      ${info.urls.map(u => `<p class="num">Register &amp; back office: <a href="${esc(u)}" target="_blank">${esc(u)}</a><br>Customer display: <a href="${esc(u)}/display.html?register=1" target="_blank">${esc(u)}/display.html?register=1</a><br>Time clock: <a href="${esc(u)}/clock.html" target="_blank">${esc(u)}/clock.html</a></p>`).join('<br>') || '<p class="muted">No network connection detected. This device is working offline.</p>'}
    </div>
    <div class="panel"><h3>Backup</h3><p class="muted" style="margin-bottom:10px">Download the whole database (products, sales, employees, time, settings). Store copies off this computer.</p>
      <button class="btn" id="backup">Download backup</button></div></div>`;
  if (window.electronAPI) {
    const printers = await window.electronAPI.listPrinters();
    const inp = v.querySelector('[name=desktop_printer]');
    inp.outerHTML = `<select class="inp" name="desktop_printer"><option value="">System default</option>${printers.map(p => `<option ${p.name === settings.desktop_printer ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`;
  }
  const loyForm = v.querySelector('form[data-i="3"]');
  const loyEx = () => {
    const f = loyForm.elements, cur = settings.currency || '$';
    const earn = Number(f.points_per_unit.value) || 0, pts = Number(f.redeem_points.value) || 1, dol = Number(f.redeem_dollars.value) || 0;
    const back = earn && dol ? (earn * dol / pts * 100).toFixed(1) : '0';
    $('loy-example').textContent = `A ${cur}50.00 purchase earns ${Math.floor(50 * earn)} points. ${pts} points = ${cur}${dol.toFixed(2)}. That returns about ${back}% of spend as rewards.`;
  };
  loyForm.addEventListener('input', loyEx); loyEx();
  if (!$('receipt-css')) document.head.insertAdjacentHTML('beforeend', `<style id="receipt-css">${RECEIPT_CSS}</style>`);
  const receiptForm = v.querySelector('form[data-i="2"]');
  const preview = () => {
    const s = { ...settings };
    ['receipt_header', 'receipt_footer', 'receipt_width', 'receipt_font', 'receipt_code'].forEach(k => { s[k] = receiptForm.elements[k].value; });
    v.querySelectorAll('#layout input[type=checkbox]').forEach(c => { s[c.name] = c.checked ? '1' : '0'; });
    applyPaper($('rprev'), s, s.receipt_width === '58' ? '58' : '80');
    $('rprev').innerHTML = receiptHtml(SAMPLE_RECEIPT, s);
  };
  preview();
  receiptForm.addEventListener('input', preview);
  $('layout').addEventListener('change', preview);
  $('layout').querySelectorAll('[data-all]').forEach(b => {
    b.onclick = () => {
      const minimal = ['show_store_name', 'show_receipt_no', 'show_date', 'show_tax', 'show_tender', 'show_code'];
      $('layout').querySelectorAll('input[type=checkbox]').forEach(c => { c.checked = b.dataset.all === '1' || minimal.includes(c.name); });
      preview();
    };
  });
  $('layout').onsubmit = async e => {
    e.preventDefault();
    const body = {};
    $('layout').querySelectorAll('input[type=checkbox]').forEach(c => { body[c.name] = c.checked ? '1' : '0'; });
    const s = await attempt(() => API.put('/settings', body), 'Receipt layout saved');
    if (s) settings = s;
  };
  v.querySelectorAll('form[data-i]').forEach(f => {
    f.onsubmit = async e => {
      e.preventDefault();
      const body = {};
      SETTINGS_PANELS[f.dataset.i][1].forEach(fd => { if (fd.k) body[fd.k] = fd.type === 'checkbox' ? (f.elements[fd.k].checked ? '1' : '0') : f.elements[fd.k].value; });
      const logo = f.querySelector('#logo');
      if (logo?.files[0]) { const fdata = new FormData(); fdata.append('file', logo.files[0]); await attempt(() => API.post('/settings/logo', fdata)); }
      const s = await attempt(() => API.put('/settings', body), 'Settings saved');
      if (s) { settings = s; window.CUR = s.currency; if (logo?.files[0]) route(); }
    };
  });
  // Cash drawer: detect ports, test unsaved values, show the audit log.
  attempt(async () => {
    const { ports, driver } = await API.get('/drawer/ports');
    $('drawer-ports').innerHTML = ports.map(p => `<option value="${esc(p.path)}">${esc(p.label)}</option>`).join('');
    $('drawer-found').textContent = ports.length ? `Found: ${ports.map(p => p.label).join(', ')}` : 'No serial ports found. Plug in the drawer and reopen Settings.';
    $('drawer-found').title = 'Driver: ' + driver;
  });
  const drawerForm = $('drawer-test').closest('form');
  $('drawer-test').onclick = async () => {
    $('drawer-result').textContent = 'Sending…';
    try {
      await API.post('/drawer/test', { port: drawerForm.elements.drawer_port.value, baud: drawerForm.elements.drawer_baud.value, command: drawerForm.elements.drawer_command.value, signal: drawerForm.elements.drawer_signal.value });
      $('drawer-result').textContent = 'Command sent. Did the drawer open? If yes, save these settings.';
      $('drawer-result').style.color = 'var(--green)';
    } catch (e) { $('drawer-result').textContent = e.message; $('drawer-result').style.color = 'var(--red)'; }
    loadDrawerLog();
  };
  drawerForm.insertAdjacentHTML('afterend', `<div class="panel"><h3>Cash drawer log</h3><p class="muted" style="margin-bottom:10px">Every time the drawer opens, by sale or by button.</p><div id="drawer-log"></div></div>`);
  const loadDrawerLog = () => attempt(async () => {
    const log = await API.get('/drawer/log');
    $('drawer-log').innerHTML = tbl(['Time', 'Register', 'By', 'Reason', 'Result'], log.map(l => [dt(l.created_at), esc(l.register_id), esc(l.user_name || ''), esc(l.reason),
      l.ok ? '<span class="tag ok">Opened</span>' : `<span class="tag ${/skipped/.test(l.reason) ? 'warn' : 'bad'}">${/skipped/.test(l.reason) ? 'Skipped' : 'Failed'}</span><div class="muted" style="font-size:11px;max-width:340px">${esc(l.error)}</div>`]), 'The drawer has not been opened yet.');
  });
  loadDrawerLog();
  $('backup').onclick = () => attempt(async () => {
    const blob = await API.get('/backup');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `swiftpos-backup-${new Date().toISOString().slice(0, 10)}.sqlite` });
    a.click(); URL.revokeObjectURL(a.href);
  });
}

// ---------- Categories & age limits ----------
async function categoriesView(v) {
  v.innerHTML = `<div class="row"><h1 class="grow">Categories & age limits</h1><button class="btn primary sm" id="cadd">Add category</button></div>
    <p class="muted">Set a minimum age on a category (for example 21 for alcohol and tobacco, 18 for lottery or knives). When a cashier adds anything from that category, the register stops and asks them to check ID before the sale can continue. The check is recorded on the receipt record, with who verified it. You can also set a minimum age on a single product.</p>
    <div id="catlist"></div>`;
  let rows = [];
  const load = async () => {
    rows = await API.get('/categories');
    $('catlist').innerHTML = tbl(['Category', 'Age limit', 'r:Products', ''], rows.map((c, i) => [`<strong>${esc(c.name)}</strong>`,
      c.min_age ? `<span class="tag warn">${c.min_age}+ ID check</span>` : '<span class="muted">None</span>', c.products,
      `<button class="btn sm" onclick="editCategory(${i})">Edit</button> <button class="btn sm danger" onclick="delCategory(${i})">Delete</button>`]), 'No categories yet.');
  };
  const form = c => formModal(c ? 'Edit category' : 'Add category', [
    { k: 'name', label: 'Category name', required: true },
    { k: 'min_age', label: 'Minimum customer age (0 = no age limit)', type: 'number', min: '0', max: '99', step: '1', required: true },
    { type: 'note', html: 'Common limits: <strong>21</strong> for alcohol and tobacco, <strong>18</strong> for lottery, vapes or knives. The register will require an ID check for every item in this category.' },
  ], c ? { name: c.name, min_age: c.min_age } : { min_age: 0 }, 'Save');
  window.editCategory = async i => {
    const c = rows[i], val = await form(c);
    if (val && await attempt(() => API.put('/categories/' + encodeURIComponent(c.name), val), 'Category saved')) load();
  };
  window.delCategory = async i => {
    if (await confirmBox(`Delete "${rows[i].name}"?`, 'Only empty categories can be deleted.', 'Delete')) { await attempt(() => API.del('/categories/' + encodeURIComponent(rows[i].name)), 'Category deleted'); load(); }
  };
  $('cadd').onclick = async () => { const val = await form(null); if (val && await attempt(() => API.post('/categories', val), 'Category added')) load(); };
  await load();
}

// ---------- Shifts & reports ----------
async function shiftsView(v) {
  const today = new Date(); today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
  v.innerHTML = `<div class="row"><h1 class="grow">Shifts & reports</h1></div>
    <div class="panel row"><strong>Daily report</strong><input type="date" class="inp" id="day-d" value="${today.toISOString().slice(0, 10)}" style="width:auto">
      <button class="btn primary sm" id="day-dl">Download day report (PDF)</button><span class="muted">All registers, all employees for that date.</span></div>
    <div class="row">${rangeCtl('shr', 'week')}<select class="inp" id="sh-emp" style="width:auto"><option value="">All employees</option></select>
      <input class="inp" id="sh-q" type="search" placeholder="Search employee name" style="width:200px">
      <input class="inp" id="sh-reg" placeholder="Register" style="width:100px">
      <select class="inp" id="sh-status" style="width:auto"><option value="">Open and closed</option><option value="closed">Closed</option><option value="open">Open now</option></select>
      <button class="btn sm" id="sh-csv">Export CSV</button></div>
    <div id="sh-list"></div>`;
  let rows = [], timer;
  const people = await API.get('/shifts/people');
  $('sh-emp').innerHTML += people.map(p => `<option value="${p.user_id}">${esc(p.user_name)}</option>`).join('');
  const varCell = s => (s.status === 'open' ? '<span class="tag warn">Open</span>' : s.variance == null ? '—' :
    s.variance === 0 ? '<span class="tag ok">Balanced</span>' : `<span style="color:var(--red)">${s.variance > 0 ? 'Over ' : 'Short '}${money(Math.abs(s.variance))}</span>`);
  const load = async () => {
    const qs = new URLSearchParams(rangeQS('shr'));
    for (const [k, id] of [['user_id', 'sh-emp'], ['q', 'sh-q'], ['register', 'sh-reg'], ['status', 'sh-status']]) if ($(id).value.trim()) qs.set(k, $(id).value.trim());
    rows = await API.get('/shifts?' + qs);
    const fmt = iso => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
    $('sh-list').innerHTML = `<div class="tbl-wrap"><table><thead><tr><th>Opened</th><th>Closed</th><th>Employee</th><th>Reg</th><th class="r">Start cash</th><th class="r">Sales</th><th class="r">Expected</th><th class="r">Counted</th><th>Over / short</th><th></th></tr></thead><tbody>
      ${rows.length ? rows.map(s => `<tr class="click" data-sh="${s.id}" tabindex="0"><td>${fmt(s.opened_at)}</td><td>${fmt(s.closed_at)}</td><td>${esc(s.user_name)}${s.closed_by && s.closed_by !== s.user_name ? `<div class="muted" style="font-size:11px">closed by ${esc(s.closed_by)}</div>` : ''}</td>
        <td>${esc(s.register_id)}</td><td class="r num">${money(s.opening_cash)}</td><td class="r num">${money(s.sales_total || 0)}<div class="muted" style="font-size:11px">${s.sales_count || 0} sales</div></td>
        <td class="r num">${s.expected_cash == null ? '—' : money(s.expected_cash)}</td><td class="r num">${s.counted_cash == null ? '—' : money(s.counted_cash)}</td><td>${varCell(s)}</td>
        <td><button class="btn sm" data-pdf="${s.id}">PDF</button></td></tr>`).join('') : '<tr><td colspan="10" class="muted">No shifts match these filters.</td></tr>'}</tbody></table></div>`;
  };
  $('sh-list').onclick = e => {
    const pdf = e.target.closest('[data-pdf]');
    if (pdf) return attempt(() => downloadFile(`/shifts/${pdf.dataset.pdf}/report.pdf`, `shift-${pdf.dataset.pdf}-report.pdf`), 'Report downloaded');
    const tr = e.target.closest('tr[data-sh]'); if (tr) shiftDetail(Number(tr.dataset.sh), load);
  };
  $('sh-list').onkeydown = e => { if (e.key === 'Enter') e.target.closest?.('tr[data-sh]')?.click(); };
  $('sh-q').oninput = () => { clearTimeout(timer); timer = setTimeout(() => attempt(load), 300); };
  ['sh-emp', 'sh-status'].forEach(id => { $(id).onchange = () => attempt(load); });
  $('sh-reg').onchange = () => attempt(load);
  $('day-dl').onclick = () => {
    const d = $('day-d').value; if (!d) return toast('Pick a date.', 'e');
    attempt(() => downloadFile(`/reports/day.pdf?${dayRange(new Date(d + 'T12:00:00').toISOString())}`, `day-report-${d}.pdf`), 'Report downloaded');
  };
  $('sh-csv').onclick = () => downloadCsv('shifts.csv', [['Shift', 'Register', 'Employee', 'Opened', 'Closed', 'Closed by', 'Starting cash', 'Sales', 'Sales total', 'Expected cash', 'Counted cash', 'Over/short', 'Status', 'Opening note', 'Closing note'],
    ...rows.map(s => [s.id, s.register_id, s.user_name, s.opened_at, s.closed_at, s.closed_by, s.opening_cash, s.sales_count, s.sales_total, s.expected_cash, s.counted_cash, s.variance, s.status, s.open_note, s.close_note])]);
  wireRange('shr', load);
  await load();
}
async function shiftDetail(id, onChange) {
  const d = await attempt(() => API.get(`/shifts/${id}/summary`));
  if (!d) return;
  const sh = d.shift, c = d.cash, t = d.totals;
  const { el, close } = showModal(`
    <div class="row"><h2 class="grow" style="margin:0">Shift #${sh.id}, register ${esc(sh.register_id)}</h2><span class="tag ${sh.status === 'open' ? 'warn' : 'ok'}">${sh.status}</span></div>
    <p class="muted" style="margin:6px 0 14px">${esc(sh.user_name)}, ${dt(sh.opened_at)} to ${sh.closed_at ? dt(sh.closed_at) : 'now'}${sh.closed_by ? `, closed by ${esc(sh.closed_by)}` : ''}</p>
    <div class="kv"><div><small>Starting cash</small><b class="num">${money(c.opening)}</b></div><div><small>Cash sales</small><b class="num">${money(c.cashSales)}</b></div>
      <div><small>Paid in / out</small><b class="num">+${money(c.paidIn)} / -${money(c.paidOut)}</b></div><div><small>Expected</small><b class="num">${money(c.expected)}</b></div>
      <div><small>Counted</small><b class="num">${c.counted == null ? '—' : money(c.counted)}</b></div>
      <div><small>Over / short</small><b style="color:${c.variance ? 'var(--red)' : 'var(--green)'}">${c.variance == null ? '—' : c.variance === 0 ? 'Balanced' : (c.variance > 0 ? 'Over ' : 'Short ') + money(Math.abs(c.variance))}</b></div></div>
    <div class="kv"><div><small>Sales</small><b>${t.count}</b></div><div><small>Net sales</small><b class="num">${money(t.net)}</b></div><div><small>Tax</small><b class="num">${money(t.tax)}</b></div>
      <div><small>Discounts</small><b class="num">${money(t.discount)}</b></div><div><small>Voided</small><b>${t.voidCount} (${money(t.voidTotal)})</b></div><div><small>Paid with points</small><b class="num">${money(t.pointsPaid)}</b></div></div>
    ${sh.open_note || sh.close_note ? `<p class="muted" style="margin-bottom:10px">${[sh.open_note && 'Opening: ' + esc(sh.open_note), sh.close_note && 'Closing: ' + esc(sh.close_note)].filter(Boolean).join('<br>')}</p>` : ''}
    <div class="split"><div><h3 style="margin-bottom:8px">Payment methods</h3>${tbl(['Method', 'r:Sales', 'r:Total'], d.byMethod.map(m => [esc(m.method), m.count, money(m.total)]), 'No sales.')}
      <h3 style="margin:14px 0 8px">Cash in / out</h3>${tbl(['Time', 'Reason', 'r:Amount'], d.movements.map(m => [new Date(m.created_at).toLocaleTimeString(), esc(m.reason), (m.type === 'in' ? '+' : '-') + money(m.amount)]), 'None.')}</div>
      <div><h3 style="margin-bottom:8px">Top items</h3>${tbl(['Item', 'r:Qty', 'r:Revenue'], d.items.slice(0, 8).map(i => [esc(i.name), i.qty, money(i.revenue)]), 'No items sold.')}</div></div>
    <h3 style="margin:14px 0 8px">Transactions</h3><div id="shtx">${txTable(d.sales.map(s => ({ ...s })), 'No transactions in this shift.')}</div>
    <div class="modal-foot">${sh.status === 'open' ? '<button class="btn danger" data-force>Close this shift</button>' : ''}<button class="btn" data-pdf>Download PDF report</button><button class="btn primary" data-close>Close</button></div>`, 'wide');
  el.querySelector('[data-pdf]').onclick = () => attempt(() => downloadFile(`/shifts/${id}/report.pdf`, `shift-${id}-report.pdf`), 'Report downloaded');
  el.querySelector('#shtx').onclick = e => { const tr = e.target.closest('tr[data-sale]'); if (tr) openTransaction(Number(tr.dataset.sale)); };
  const force = el.querySelector('[data-force]');
  if (force) force.onclick = async () => {
    const val = await formModal('Close shift', [{ type: 'note', html: `Expected in drawer: <strong>${money(c.expected)}</strong>. Use this only when the cashier has left without closing.` },
      { k: 'counted_cash', label: 'Cash counted', type: 'number', step: '0.01', min: '0', required: true }, { k: 'note', label: 'Note', value: 'Closed by manager' }], {}, 'Close shift');
    if (val && await attempt(() => API.post(`/shifts/${id}/close`, val), 'Shift closed')) { close(); onChange?.(); shiftDetail(id, onChange); }
  };
}

// ---------- My account ----------
async function account(v) {
  v.innerHTML = `<h1>My account</h1><form class="panel" id="pw" style="max-width:420px"><h3>Change password</h3>
    ${fieldHtml({ k: 'current', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password' })}
    ${fieldHtml({ k: 'next', label: 'New password (6+ characters)', type: 'password', required: true, min: undefined, autocomplete: 'new-password' })}
    <button class="btn primary">Change password</button></form>`;
  $('pw').onsubmit = async e => {
    e.preventDefault();
    if (await attempt(() => API.post('/auth/password', { current: e.target.current.value, next: e.target.next.value }), 'Password changed')) e.target.reset();
  };
}

(async () => {
  settings = await attempt(() => API.get('/settings')) || {};
  window.CUR = settings.currency || '$';
  route();
})();
