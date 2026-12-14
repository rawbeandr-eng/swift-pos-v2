const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const bwipjs = require('bwip-js');
const db = require('./db');
const { all, get, run, tx } = db;
const { auth, sign, permsFor } = require('./auth');
const { buildReceipt, printNetwork } = require('./receipt');
const { carts, regId } = require('./realtime');
const drawer = require('./drawer');
const reports = require('./reports');
const openShift = register => get("SELECT * FROM shifts WHERE register_id=? AND status='open' ORDER BY id DESC LIMIT 1", [register]);

// Opens the serial cash drawer and records every attempt (who, why, success) for cash accountability.
async function kickDrawer(s, register, reason, userName, saleId) {
  let skip = null, error = null;
  if (!s.drawer_port) skip = 'No cash drawer port is saved in Settings → Cash drawer.';
  else if (String(s.drawer_register || '1').trim() !== String(register).trim()) {
    skip = `This sale was on register ${register}, but the drawer is set to register ${s.drawer_register}. Make the two numbers match.`;
  }
  if (skip) {
    run('INSERT INTO drawer_log(register_id,user_name,reason,sale_id,ok,error,created_at) VALUES(?,?,?,?,0,?,?)',
      [register, userName, reason + ' (skipped)', saleId || null, skip, new Date().toISOString()]);
    return { skipped: true, reason: skip };
  }
  try { await drawer.openDrawer({ port: s.drawer_port, baud: s.drawer_baud, command: s.drawer_command, signal: s.drawer_signal }); }
  catch (e) { error = e.message; }
  run('INSERT INTO drawer_log(register_id,user_name,reason,sale_id,ok,error,created_at) VALUES(?,?,?,?,?,?,?)',
    [register, userName, reason, saleId || null, error ? 0 : 1, error, new Date().toISOString()]);
  return error ? { error } : { opened: true };
}

const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const fail = (status, message, info) => Object.assign(new Error(message), { status, expose: true, info });
// Wrap handlers: returned values are sent as JSON, thrown/rejected errors go to the error handler.
const h = fn => (req, res, next) => {
  try {
    Promise.resolve(fn(req, res)).then(v => { if (v !== undefined && !res.headersSent) res.json(v); }).catch(next);
  } catch (e) { next(e); }
};
const lanUrls = port => Object.values(os.networkInterfaces()).flat()
  .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${port}`);

// Simple brute-force guard for passwords and PINs: 5 misses per IP -> 60 s lockout.
const attempts = new Map();
const guard = ip => { const a = attempts.get(ip); if (a?.until > Date.now()) throw fail(429, 'Too many failed attempts. Wait a minute and try again.'); };
const miss = ip => { const a = attempts.get(ip) || { n: 0 }; if (++a.n >= 5) { a.until = Date.now() + 60000; a.n = 0; } attempts.set(ip, a); };

function range(q) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  return { from: q.from || start.toISOString(), to: q.to || new Date(Date.now() + 864e5).toISOString() };
}

const storage = multer.diskStorage({
  destination: db.UPLOAD_DIR,
  filename: (req, f, cb) => cb(null, crypto.randomBytes(8).toString('hex') + path.extname(f.originalname).toLowerCase()),
});
const upload = multer({
  storage,
  limits: { fileSize: 60 * 1024 * 1024 },
  fileFilter: (req, f, cb) => cb(null, /^(image|video)\//.test(f.mimetype)),
});

const CUSTOMER_COLS = 'id, name, phone, email, birthday, notes, points, total_spent, visits, last_visit, created_at, (pin_hash IS NOT NULL) has_pin';
const publicUser = u => ({ id: u.id, name: u.name, username: u.username, role: u.role, permissions: permsFor(u.role), mustChange: !!u.must_change });
function loadSale(id) {
  const sale = get('SELECT * FROM sales WHERE id=?', [id]);
  if (!sale) throw fail(404, 'Sale not found.');
  return {
    sale,
    items: all('SELECT * FROM sale_items WHERE sale_id=? ORDER BY id', [id]),
    customer: sale.customer_id ? get(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [sale.customer_id]) || null : null,
  };
}
// Points ledger: every change to a customer's balance is recorded with a reason.
function addPoints(customerId, change, reason, saleId, userName) {
  if (!change) return;
  run('UPDATE customers SET points=MAX(0, points+?) WHERE id=?', [change, customerId]);
  const balance = get('SELECT points FROM customers WHERE id=?', [customerId]).points;
  run('INSERT INTO loyalty_ledger(customer_id,change,balance,reason,sale_id,user_name,created_at) VALUES(?,?,?,?,?,?,?)',
    [customerId, change, balance, reason, saleId || null, userName || null, new Date().toISOString()]);
}
const imageUpload = multer({ storage, limits: { fileSize: 8 * 1024 * 1024 }, fileFilter: (req, f, cb) => cb(null, /^image\/(png|jpeg|webp|gif)$/.test(f.mimetype)) });
const removeUpload = name => { if (name) fs.rm(path.join(db.UPLOAD_DIR, path.basename(name)), { force: true }, () => {}); };
function validPin(pin) { if (!/^\d{4,8}$/.test(String(pin))) throw fail(400, 'PIN must be 4 to 8 digits.'); return db.hashPin(pin); }
function weekKey(iso) { const d = new Date(iso); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toDateString(); }

module.exports = function routes(io) {
  const api = express.Router();

  // ---------- Public (no sign-in) ----------
  api.get('/public/display', h(() => {
    const s = db.getSettings();
    return {
      settings: { store_name: s.store_name, currency: s.currency, display_welcome: s.display_welcome, display_thanks: s.display_thanks, slide_seconds: s.slide_seconds, receipt_logo: s.receipt_logo },
      media: all('SELECT id, filename, mime, duration FROM media WHERE active=1 ORDER BY sort, id'),
    };
  }));
  api.get('/public/info', h(req => ({ store: db.getSetting('store_name'), urls: lanUrls(req.socket.localPort) })));
  api.get('/barcode', h(async (req, res) => {
    const text = String(req.query.text || '').slice(0, 120);
    if (!text) throw fail(400, 'Missing text.');
    const qr = req.query.type !== 'code128';
    const png = await bwipjs.toBuffer(qr ? { bcid: 'qrcode', text, scale: 4 } : { bcid: 'code128', text, scale: 2, height: 10, includetext: false });
    res.type('png').set('Cache-Control', 'max-age=86400').send(png);
  }));

  // ---------- Auth ----------
  api.post('/auth/login', h(req => {
    guard(req.ip);
    const u = get('SELECT * FROM users WHERE username=? AND active=1', [String(req.body.username || '').trim().toLowerCase()]);
    if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash)) { miss(req.ip); throw fail(401, 'Username or password is incorrect.'); }
    attempts.delete(req.ip);
    return { token: sign(u), user: publicUser(u) };
  }));
  api.get('/auth/me', auth(), h(req => publicUser(get('SELECT * FROM users WHERE id=?', [req.user.id]))));
  api.post('/auth/password', auth(), h(req => {
    const u = get('SELECT * FROM users WHERE id=?', [req.user.id]);
    const { current = '', next = '' } = req.body;
    if (!bcrypt.compareSync(String(current), u.password_hash)) throw fail(400, 'Current password is incorrect.');
    if (String(next).length < 6) throw fail(400, 'New password must be at least 6 characters.');
    run('UPDATE users SET password_hash=?, must_change=0 WHERE id=?', [bcrypt.hashSync(String(next), 10), u.id]);
    return { ok: true };
  }));

  // ---------- Products ----------
  api.get('/products', auth('pos', 'products'), h(req =>
    all(`SELECT p.*, MAX(COALESCE(c.min_age,0), COALESCE(p.min_age,0)) age_min FROM products p LEFT JOIN categories c ON c.name=p.category
         ${req.query.all ? '' : 'WHERE p.active=1'} ORDER BY p.category, p.name`)));
  const productFields = b => [String(b.name || '').trim(), String(b.sku || '').trim() || null, String(b.category || 'General').trim(),
    r2(b.price), r2(b.cost || 0), Number(b.stock) || 0, Number(b.low_stock ?? 5), b.taxable === false || b.taxable === 0 || b.taxable === '0' ? 0 : 1,
    String(b.emoji || '📦').slice(0, 8), b.active === false || b.active === 0 || b.active === '0' ? 0 : 1,
    Number(b.min_age) > 0 ? Math.floor(Number(b.min_age)) : null];
  const touchCategory = name => run('INSERT OR IGNORE INTO categories(name) VALUES(?)', [name]);
  api.post('/products', auth('products'), h(req => {
    const f = productFields({ ...req.body, category: String(req.body.new_category || '').trim() || req.body.category });
    if (!f[0]) throw fail(400, 'Product name is required.');
    touchCategory(f[2]);
    const { id } = run('INSERT INTO products(name,sku,category,price,cost,stock,low_stock,taxable,emoji,active,min_age) VALUES(?,?,?,?,?,?,?,?,?,?,?)', f);
    return get('SELECT * FROM products WHERE id=?', [id]);
  }));
  api.post('/products/import', auth('products'), h(req => {
    const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
    let added = 0, updated = 0;
    tx(() => rows.forEach(r => {
      const f = productFields(r);
      if (!f[0]) return;
      const existing = f[1] && get('SELECT id FROM products WHERE sku=?', [f[1]]);
      if (existing) { run('UPDATE products SET name=?,category=?,price=?,stock=? WHERE id=?', [f[0], f[2], f[3], f[5], existing.id]); updated++; }
      else { touchCategory(f[2]); run('INSERT INTO products(name,sku,category,price,cost,stock,low_stock,taxable,emoji,active,min_age) VALUES(?,?,?,?,?,?,?,?,?,?,?)', f); added++; }
    }));
    return { added, updated };
  }));
  api.put('/products/:id', auth('products'), h(req => {
    const cur = get('SELECT * FROM products WHERE id=?', [req.params.id]);
    if (!cur) throw fail(404, 'Product not found.');
    const f = productFields({ ...cur, ...req.body, category: String(req.body.new_category || '').trim() || req.body.category || cur.category });
    touchCategory(f[2]);
    run('UPDATE products SET name=?,sku=?,category=?,price=?,cost=?,stock=?,low_stock=?,taxable=?,emoji=?,active=?,min_age=? WHERE id=?', [...f, cur.id]);
    return get('SELECT * FROM products WHERE id=?', [cur.id]);
  }));
  api.delete('/products/:id', auth('products'), h(req => {
    const p = get('SELECT image FROM products WHERE id=?', [req.params.id]);
    run('DELETE FROM products WHERE id=?', [req.params.id]);
    removeUpload(p?.image);
    return { ok: true };
  }));
  api.post('/products/:id/image', auth('products'), imageUpload.single('image'), h(req => {
    const p = get('SELECT * FROM products WHERE id=?', [req.params.id]);
    if (!p) throw fail(404, 'Product not found.');
    if (!req.file) throw fail(400, 'Choose a PNG, JPG, WebP or GIF image up to 8 MB.');
    run('UPDATE products SET image=? WHERE id=?', [req.file.filename, p.id]);
    removeUpload(p.image);
    return get('SELECT * FROM products WHERE id=?', [p.id]);
  }));
  api.delete('/products/:id/image', auth('products'), h(req => {
    const p = get('SELECT * FROM products WHERE id=?', [req.params.id]);
    if (p?.image) { run('UPDATE products SET image=NULL WHERE id=?', [p.id]); removeUpload(p.image); }
    return { ok: true };
  }));

  // ---------- Categories (with optional minimum age) ----------
  api.get('/categories', auth('pos', 'products'), h(() =>
    all(`SELECT c.name, c.min_age, (SELECT COUNT(*) FROM products p WHERE p.category=c.name) products FROM categories c ORDER BY c.name`)));
  api.post('/categories', auth('products'), h(req => {
    const name = String(req.body.name || '').trim().slice(0, 60);
    if (!name) throw fail(400, 'Category name is required.');
    if (get('SELECT name FROM categories WHERE name=? COLLATE NOCASE', [name])) throw fail(409, 'That category already exists.');
    run('INSERT INTO categories(name,min_age) VALUES(?,?)', [name, Math.max(0, Math.floor(Number(req.body.min_age) || 0))]);
    return { ok: true };
  }));
  api.put('/categories/:name', auth('products'), h(req => {
    const cur = get('SELECT * FROM categories WHERE name=?', [req.params.name]);
    if (!cur) throw fail(404, 'Category not found.');
    const name = String(req.body.name ?? cur.name).trim().slice(0, 60);
    if (!name) throw fail(400, 'Category name is required.');
    if (name !== cur.name && get('SELECT name FROM categories WHERE name=? COLLATE NOCASE', [name])) throw fail(409, 'Another category already has that name.');
    tx(() => {
      run('UPDATE categories SET name=?, min_age=? WHERE name=?', [name, Math.max(0, Math.floor(Number(req.body.min_age ?? cur.min_age) || 0)), cur.name]);
      if (name !== cur.name) run('UPDATE products SET category=? WHERE category=?', [name, cur.name]);
    });
    return { ok: true };
  }));
  api.delete('/categories/:name', auth('products'), h(req => {
    if (get('SELECT id FROM products WHERE category=? LIMIT 1', [req.params.name])) throw fail(409, 'Move or delete the products in this category first.');
    run('DELETE FROM categories WHERE name=?', [req.params.name]);
    return { ok: true };
  }));

  // ---------- Sales ----------
  // Loyalty points are a payment method. Spending them needs proof the customer is present and consents:
  // their PIN if they set one, else the last 4 digits of their phone, else the cashier confirming identity.
  function checkRedeemAuth(customer, a, ip) {
    guard(ip);
    a = a || {};
    let type, ok, msg;
    if (customer.pin_hash) { type = 'pin'; msg = 'Incorrect loyalty PIN.'; ok = a.type === 'pin' && /^\d{4,8}$/.test(String(a.value)) && db.hashPin(a.value) === customer.pin_hash; }
    else if (customer.phone) { type = 'phone'; msg = "Those digits don't match the phone number on file."; ok = a.type === 'phone' && String(a.value).replace(/\D/g, '') === customer.phone.replace(/\D/g, '').slice(-4); }
    else { type = 'staff'; msg = "Confirm that you've checked the customer's identity."; ok = a.type === 'staff' && a.value === true; }
    if (!ok) { miss(ip); throw fail(403, msg, { code: 'AUTH_FAILED', auth: type }); }
    attempts.delete(ip);
    return type;
  }
  const catAge = name => get('SELECT min_age FROM categories WHERE name=?', [name])?.min_age || 0;

  api.post('/sales', auth('pos'), h(async req => {
    const { items = [], discount = {}, note = '', tendered } = req.body;
    const method = req.body.method || 'cash';
    const register = regId(req.body.register);
    if (!Array.isArray(items) || !items.length) throw fail(400, 'Add at least one item.');
    if (!['cash', 'card', 'mobile', 'other', 'loyalty'].includes(method)) throw fail(400, 'Choose a payment method.');
    const s = db.getSettings();
    const m = n => s.currency + Number(n).toFixed(2);
    const customer = req.body.customer_id ? get('SELECT * FROM customers WHERE id=?', [req.body.customer_id]) : null;
    if (req.body.customer_id && !customer) throw fail(400, 'That customer no longer exists. Remove them from the sale.');
    const loyalty = s.loyalty_enabled === '1';
    const shift = openShift(register);
    if (!shift && s.require_shift === '1') throw fail(409, `Start a shift on register ${register} before taking payments.`, { code: 'SHIFT_REQUIRED' });
    let finalMethod = method;

    const id = tx(() => {
      // Prices always come from the database, never from the client.
      const lines = items.map(it => {
        const qty = Number(it.qty);
        if (!(qty > 0)) throw fail(400, 'Quantities must be greater than zero.');
        if (it.product_id) {
          const p = get('SELECT * FROM products WHERE id=? AND active=1', [it.product_id]);
          if (!p) throw fail(400, 'An item in the cart is no longer for sale. Remove it and try again.');
          return { product_id: p.id, name: p.name, sku: p.sku, category: p.category, qty, price: p.price, taxable: p.taxable, min_age: Math.max(catAge(p.category), p.min_age || 0) };
        }
        const price = r2(it.price), category = String(it.category || '').slice(0, 60);
        if (!(price > 0)) throw fail(400, 'Custom items need a price above zero.');
        return { product_id: null, name: String(it.name || 'Custom item').slice(0, 80), sku: '', category, qty, price,
          taxable: it.taxable === false || it.taxable === 0 ? 0 : 1, min_age: catAge(category) };
      });
      const maxAge = Math.max(0, ...lines.map(l => l.min_age));
      if (maxAge > 0 && !req.body.age_verified) {
        throw fail(400, `Age check needed: this sale has items for customers ${maxAge}+. Check ID and confirm before taking payment.`, { code: 'AGE_REQUIRED', min_age: maxAge });
      }
      lines.forEach(l => { l.line_total = r2(l.qty * l.price); });
      const subtotal = r2(lines.reduce((a, l) => a + l.line_total, 0));
      const dv = Number(discount.value) || 0;
      const disc = r2(Math.min(Math.max(discount.type === 'fixed' ? dv : subtotal * dv / 100, 0), subtotal));
      const taxable = lines.filter(l => l.taxable).reduce((a, l) => a + l.line_total, 0);
      const tax = r2(taxable * (subtotal ? 1 - disc / subtotal : 0) * (Number(s.tax_rate) || 0) / 100);
      const total = r2(subtotal - disc + tax);

      // Points pay toward the total (after tax), like any other tender.
      let redeemPts = Math.floor(Number(req.body.redeem_points) || 0), redeemVal = 0, redeemAuth = null;
      const pv = Number(s.point_value) || 0;
      if (redeemPts > 0) {
        if (!customer || !loyalty || !pv) throw fail(400, 'Points can only be used by a linked customer when loyalty is turned on.');
        if (redeemPts > customer.points) throw fail(400, `${customer.name} only has ${customer.points} points.`);
        if (redeemPts < (Number(s.min_redeem) || 0)) throw fail(400, `Use at least ${s.min_redeem} points at a time.`);
        redeemPts = Math.min(redeemPts, Math.floor(total / pv + 1e-9)); // never take more points than the bill needs
        redeemVal = r2(redeemPts * pv);
        redeemAuth = checkRedeemAuth(customer, req.body.redeem_auth, req.ip);
      }
      const due = r2(total - redeemVal);
      if (method === 'loyalty' && due > 0) throw fail(400, `Points cover ${m(redeemVal)} of ${m(total)}. Choose how to pay the remaining ${m(due)}.`);
      finalMethod = due === 0 && redeemVal > 0 ? 'loyalty' : method;
      if (finalMethod === 'loyalty' && !redeemVal) throw fail(400, 'Choose how to pay.');
      const paid = finalMethod === 'cash' ? r2(tendered ?? due) : finalMethod === 'loyalty' ? 0 : due;
      if (finalMethod === 'cash' && paid < due) throw fail(400, 'Cash tendered is less than the amount due.');
      const change = finalMethod === 'cash' ? r2(paid - due) : 0;
      const earned = customer && loyalty ? Math.floor(due * (Number(s.points_per_unit) || 0)) : 0;

      const now = new Date().toISOString();
      const sale = run(`INSERT INTO sales(user_id,cashier,register_id,subtotal,discount,tax,total,method,tendered,change_due,note,created_at,
          customer_id,customer_name,points_earned,points_redeemed,redeem_value,shift_id,age_min,age_verified_by,age_method,redeem_auth)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [req.user.id, req.user.name, register, subtotal, disc, tax, total, finalMethod, paid, change, String(note).slice(0, 200), now,
          customer?.id, customer?.name, earned, redeemPts, redeemVal, shift?.id, maxAge || null, maxAge ? req.user.name : null,
          maxAge ? String(req.body.age_method || 'id').slice(0, 10) : null, redeemAuth]);
      const rno = 'R' + String(sale.id).padStart(6, '0');
      run('UPDATE sales SET receipt_no=? WHERE id=?', [rno, sale.id]);
      lines.forEach(l => {
        run('INSERT INTO sale_items(sale_id,product_id,name,sku,category,qty,price,line_total,taxable,min_age) VALUES(?,?,?,?,?,?,?,?,?,?)',
          [sale.id, l.product_id, l.name, l.sku, l.category, l.qty, l.price, l.line_total, l.taxable, l.min_age || null]);
        if (l.product_id) run('UPDATE products SET stock=stock-? WHERE id=?', [l.qty, l.product_id]);
      });
      if (customer) {
        run('UPDATE customers SET total_spent=total_spent+?, visits=visits+1, last_visit=? WHERE id=?', [total, now, customer.id]);
        if (redeemPts) addPoints(customer.id, -redeemPts, `Paid with points on ${rno}`, sale.id, req.user.name);
        if (earned) addPoints(customer.id, earned, `Earned on ${rno}`, sale.id, req.user.name);
      }
      return sale.id;
    });

    db.saveNow(); // sales hit the disk before the register is told they succeeded
    const out = loadSale(id);
    carts.set(register, { items: [] });
    io.to('display:' + register).emit('sale:complete', { total: out.sale.total, due: r2(out.sale.total - out.sale.redeem_value), tendered: out.sale.tendered, change: out.sale.change_due, method: finalMethod,
      pointsPaid: out.sale.redeem_value, customer: out.customer ? { name: out.customer.name, points: out.customer.points, earned: out.sale.points_earned } : null });
    io.to('admin').emit('sale:new', out.sale);
    if (s.printer_ip && s.auto_print === '1') printNetwork(buildReceipt(out.sale, out.items, s, out.customer), s.printer_ip, s.printer_port).catch(e => console.warn(e.message));
    if (s.drawer_when === 'all' || (s.drawer_when === 'cash' && finalMethod === 'cash')) {
      out.drawer = await kickDrawer(s, register, `Sale ${out.sale.receipt_no} (${finalMethod})`, req.user.name, out.sale.id);
    } else if (s.drawer_port) {
      out.drawer = { skipped: true, reason: s.drawer_when === 'cash' ? 'The drawer is set to open on cash sales only.' : 'Automatic opening is turned off.', quiet: s.drawer_when === 'cash' };
    }
    return out;
  }));
  // Transaction history. Cashiers (pos) can look up and reprint; voiding still needs the sales permission.
  api.get('/sales', auth('pos', 'sales', 'reports', 'customers'), h(req => {
    const q = req.query, where = [], p = [];
    if (q.customer_id) { where.push('customer_id=?'); p.push(q.customer_id); }
    else { const r = range(q); where.push('created_at>=? AND created_at<?'); p.push(r.from, r.to); }
    if (q.method) { where.push('method=?'); p.push(q.method); }
    if (q.status) { where.push('status=?'); p.push(q.status); }
    if (q.register) { where.push('register_id=?'); p.push(q.register); }
    if (q.q) {
      const like = '%' + String(q.q).trim() + '%';
      where.push('(receipt_no LIKE ? OR cashier LIKE ? OR customer_name LIKE ? OR note LIKE ? OR id IN (SELECT sale_id FROM sale_items WHERE name LIKE ? OR sku LIKE ?))');
      p.push(like, like, like, like, like, like);
    }
    return all(`SELECT sales.*, (SELECT SUM(qty) FROM sale_items WHERE sale_id=sales.id) item_count FROM sales
                WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, [...p, Math.min(Number(q.limit) || 500, 5000)]);
  }));
  api.get('/sales/:id', auth('pos', 'sales', 'reports', 'customers'), h(req => loadSale(req.params.id)));
  api.post('/sales/:id/void', auth('sales'), h(req => {
    const { sale, items } = loadSale(req.params.id);
    if (sale.status !== 'completed') throw fail(409, 'This sale is already void.');
    tx(() => {
      items.forEach(i => { if (i.product_id) run('UPDATE products SET stock=stock+? WHERE id=?', [i.qty, i.product_id]); });
      run("UPDATE sales SET status='void' WHERE id=?", [sale.id]);
      if (sale.customer_id && get('SELECT id FROM customers WHERE id=?', [sale.customer_id])) {
        run('UPDATE customers SET total_spent=MAX(0,total_spent-?), visits=MAX(0,visits-1) WHERE id=?', [sale.total, sale.customer_id]);
        addPoints(sale.customer_id, (sale.points_redeemed || 0) - (sale.points_earned || 0), `Reversed: ${sale.receipt_no} voided`, sale.id, req.user.name);
      }
    });
    db.saveNow();
    return loadSale(sale.id);
  }));
  api.post('/sales/:id/print', auth('pos', 'sales'), h(async req => {
    const s = db.getSettings();
    if (!s.printer_ip) throw fail(400, 'Add a network printer IP in Settings → Printing first.');
    const { sale, items, customer } = loadSale(req.params.id);
    await printNetwork(buildReceipt(sale, items, s, customer), s.printer_ip, s.printer_port);
    return { ok: true };
  }));
  api.get('/sales/:id/escpos', auth('pos', 'sales'), h((req, res) => {
    const { sale, items, customer } = loadSale(req.params.id);
    res.type('application/octet-stream').attachment(`${sale.receipt_no}.bin`).send(buildReceipt(sale, items, db.getSettings(), customer));
  }));

  // ---------- Customers & loyalty ----------
  const validCustomerPin = pin => { if (!/^\d{4,8}$/.test(String(pin))) throw fail(400, 'A loyalty PIN is 4 to 8 digits.'); return db.hashPin(pin); };
  const customerFields = b => {
    const name = String(b.name || '').trim();
    if (!name) throw fail(400, 'Customer name is required.');
    const email = String(b.email || '').trim();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw fail(400, 'That email address looks incomplete.');
    return [name, String(b.phone || '').replace(/[^\d+]/g, '') || null, email || null, String(b.birthday || '') || null, String(b.notes || '').slice(0, 500)];
  };
  api.get('/customers', auth('pos', 'customers'), h(req => {
    const like = '%' + String(req.query.q || '').trim() + '%', digits = String(req.query.q || '').replace(/\D/g, '');
    return all(`SELECT ${CUSTOMER_COLS} FROM customers WHERE name LIKE ? OR email LIKE ? ${digits ? 'OR phone LIKE ?' : ''}
                ORDER BY (last_visit IS NULL), last_visit DESC, name LIMIT ?`,
    [like, like, ...(digits ? ['%' + digits + '%'] : []), Math.min(Number(req.query.limit) || 50, 2000)]);
  }));
  api.post('/customers', auth('pos', 'customers'), h(req => {
    const pin = req.body.pin ? validCustomerPin(req.body.pin) : null;
    const { id } = run('INSERT INTO customers(name,phone,email,birthday,notes,created_at,pin_hash) VALUES(?,?,?,?,?,?,?)', [...customerFields(req.body), new Date().toISOString(), pin]);
    const bonus = Math.floor(Number(req.body.welcome_points) || 0);
    if (bonus > 0 && req.user.permissions.includes('customers')) addPoints(id, bonus, 'Welcome bonus', null, req.user.name);
    return get(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [id]);
  }));
  api.get('/customers/:id', auth('pos', 'customers'), h(req => {
    const c = get(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [req.params.id]);
    if (!c) throw fail(404, 'Customer not found.');
    return {
      customer: c,
      sales: all(`SELECT sales.*, (SELECT SUM(qty) FROM sale_items WHERE sale_id=sales.id) item_count FROM sales WHERE customer_id=? ORDER BY id DESC LIMIT 200`, [c.id]),
      ledger: all('SELECT * FROM loyalty_ledger WHERE customer_id=? ORDER BY id DESC LIMIT 200', [c.id]),
      favorites: all(`SELECT i.name, SUM(i.qty) qty, SUM(i.line_total) spent FROM sale_items i JOIN sales s ON s.id=i.sale_id
                      WHERE s.customer_id=? AND s.status='completed' GROUP BY i.name ORDER BY qty DESC LIMIT 5`, [c.id]),
    };
  }));
  api.put('/customers/:id', auth('customers'), h(req => {
    const c = get('SELECT * FROM customers WHERE id=?', [req.params.id]);
    if (!c) throw fail(404, 'Customer not found.');
    const f = customerFields({ ...c, ...req.body });
    run('UPDATE customers SET name=?,phone=?,email=?,birthday=?,notes=? WHERE id=?', [...f, c.id]);
    run('UPDATE sales SET customer_name=? WHERE customer_id=?', [f[0], c.id]);
    if (req.body.pin !== undefined && req.body.pin !== null) run('UPDATE customers SET pin_hash=? WHERE id=?', [req.body.pin === '' ? null : validCustomerPin(req.body.pin), c.id]);
    return get(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [c.id]);
  }));
  api.post('/customers/:id/points', auth('customers'), h(req => {
    const c = get('SELECT * FROM customers WHERE id=?', [req.params.id]);
    if (!c) throw fail(404, 'Customer not found.');
    const change = Math.trunc(Number(req.body.change) || 0);
    if (!change) throw fail(400, 'Enter a number of points to add (or a negative number to remove).');
    if (c.points + change < 0) throw fail(400, `${c.name} only has ${c.points} points.`);
    addPoints(c.id, change, String(req.body.reason || 'Manual adjustment').slice(0, 120), null, req.user.name);
    return get(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [c.id]);
  }));
  api.delete('/customers/:id', auth('customers'), h(req => {
    tx(() => {
      run('UPDATE sales SET customer_id=NULL WHERE customer_id=?', [req.params.id]); // past sales keep the name, lose the link
      run('DELETE FROM loyalty_ledger WHERE customer_id=?', [req.params.id]);
      run('DELETE FROM customers WHERE id=?', [req.params.id]);
    });
    return { ok: true };
  }));

  // ---------- Register shifts ----------
  const canSeeShift = (req, sh) => req.user.permissions.includes('reports') || sh.user_id === req.user.id || req.user.permissions.includes('pos');
  const loadShift = (req) => {
    const sh = get('SELECT * FROM shifts WHERE id=?', [req.params.id]);
    if (!sh) throw fail(404, 'Shift not found.');
    if (!canSeeShift(req, sh)) throw fail(403, "You can only view your own shifts.");
    return sh;
  };
  api.get('/shifts/current', auth('pos'), h(req => {
    const sh = openShift(regId(req.query.register));
    return { shift: sh || null, summary: sh ? reports.shiftSummary(sh.id) : null,
      last: sh ? null : get("SELECT counted_cash, closed_at, user_name FROM shifts WHERE register_id=? AND status='closed' ORDER BY id DESC LIMIT 1", [regId(req.query.register)]) || null };
  }));
  api.post('/shifts/open', auth('pos'), h(async req => {
    const register = regId(req.body.register), s = db.getSettings();
    const existing = openShift(register);
    if (existing) throw fail(409, `Register ${register} already has a shift open (started by ${existing.user_name} at ${new Date(existing.opened_at).toLocaleTimeString()}).`);
    const cash = r2(req.body.opening_cash);
    if (!(cash >= 0)) throw fail(400, 'Enter the starting cash in the drawer (0 or more).');
    const { id } = run('INSERT INTO shifts(register_id,user_id,user_name,opened_at,opening_cash,open_note) VALUES(?,?,?,?,?,?)',
      [register, req.user.id, req.user.name, new Date().toISOString(), cash, String(req.body.note || '').slice(0, 300)]);
    db.saveNow();
    io.emit('shift:changed', { register });
    const drawerResult = s.shift_kick === '1' && s.drawer_port ? await kickDrawer(s, register, `Start shift #${id}`, req.user.name) : null;
    return { shift: get('SELECT * FROM shifts WHERE id=?', [id]), drawer: drawerResult };
  }));
  api.post('/shifts/:id/movements', auth('pos'), h(async req => {
    const sh = loadShift(req);
    if (sh.status !== 'open') throw fail(409, 'This shift is already closed.');
    const amount = r2(req.body.amount), type = req.body.type === 'in' ? 'in' : 'out';
    if (!(amount > 0)) throw fail(400, 'Enter an amount above zero.');
    if (!String(req.body.reason || '').trim()) throw fail(400, 'Enter a reason, e.g. "Bank drop" or "Bought milk for the shop".');
    run('INSERT INTO shift_movements(shift_id,type,amount,reason,user_name,created_at) VALUES(?,?,?,?,?,?)',
      [sh.id, type, amount, String(req.body.reason).trim().slice(0, 120), req.user.name, new Date().toISOString()]);
    db.saveNow();
    const s = db.getSettings();
    const drawerResult = s.drawer_port ? await kickDrawer(s, sh.register_id, `Paid ${type} ${s.currency}${amount.toFixed(2)}: ${req.body.reason}`, req.user.name) : null;
    return { summary: reports.shiftSummary(sh.id), drawer: drawerResult };
  }));
  api.get('/shifts/:id/summary', auth('pos', 'reports'), h(req => reports.shiftSummary(loadShift(req).id)));
  api.post('/shifts/:id/close', auth('pos', 'reports'), h(async req => {
    const sh = loadShift(req);
    if (sh.status !== 'open') throw fail(409, 'This shift is already closed.');
    const counted = r2(req.body.counted_cash);
    if (!(counted >= 0)) throw fail(400, 'Enter the cash you counted in the drawer.');
    const sum = reports.shiftSummary(sh.id);
    run(`UPDATE shifts SET status='closed', closed_at=?, closed_by=?, counted_cash=?, expected_cash=?, variance=?, close_note=?, sales_total=?, sales_count=? WHERE id=?`,
      [new Date().toISOString(), req.user.name, counted, sum.cash.expected, r2(counted - sum.cash.expected), String(req.body.note || '').slice(0, 300),
        sum.totals.net, sum.totals.count, sh.id]);
    db.saveNow();
    io.emit('shift:changed', { register: sh.register_id });
    const s = db.getSettings();
    if (s.shift_kick === '1' && s.drawer_port && req.body.open_drawer) await kickDrawer(s, sh.register_id, `End shift #${sh.id}`, req.user.name);
    return reports.shiftSummary(sh.id);
  }));
  api.get('/shifts', auth('reports'), h(req => {
    const q = req.query, where = [], p = [];
    const r = range(q); where.push('opened_at>=? AND opened_at<?'); p.push(r.from, r.to);
    if (q.user_id) { where.push('user_id=?'); p.push(q.user_id); }
    if (q.register) { where.push('register_id=?'); p.push(q.register); }
    if (q.status) { where.push('status=?'); p.push(q.status); }
    if (q.q) { where.push('(user_name LIKE ? OR closed_by LIKE ?)'); p.push('%' + q.q + '%', '%' + q.q + '%'); }
    const rows = all(`SELECT * FROM shifts WHERE ${where.join(' AND ')} ORDER BY opened_at DESC LIMIT 1000`, p);
    // Open shifts don't have a closing snapshot yet: fill in live figures.
    return rows.map(sh => { if (sh.status !== 'open') return sh; const live = reports.shiftSummary(sh.id); return { ...sh, sales_total: live.totals.net, sales_count: live.totals.count, expected_cash: live.cash.expected }; });
  }));
  api.get('/shifts/people', auth('reports'), h(() => all('SELECT DISTINCT user_id, user_name FROM shifts ORDER BY user_name')));
  api.get('/shifts/:id/report.pdf', auth('pos', 'reports'), h((req, res) => {
    reports.shiftPdf(res, reports.shiftSummary(loadShift(req).id), db.getSettings());
  }));
  api.get('/reports/day.pdf', auth('reports'), h((req, res) => {
    const { from, to } = range(req.query);
    reports.dayPdf(res, reports.daySummary(from, to), db.getSettings(), String(req.query.label || new Date(from).toDateString()).slice(0, 80));
  }));

  // ---------- Cash drawer ----------
  api.post('/drawer/open', auth('pos'), h(async req => {
    const s = db.getSettings(), register = regId(req.body.register);
    const r = await kickDrawer(s, register, String(req.body.reason || 'No sale').slice(0, 80), req.user.name);
    if (r.error) throw fail(502, r.error);
    if (r.skipped) throw fail(400, r.reason);
    return r;
  }));
  api.post('/drawer/test', auth('settings'), h(async req => {
    await drawer.openDrawer({ port: req.body.port, baud: req.body.baud, command: req.body.command, signal: req.body.signal }).catch(e => { throw fail(502, e.message); });
    run('INSERT INTO drawer_log(register_id,user_name,reason,ok,created_at) VALUES(?,?,?,1,?)', ['test', req.user.name, 'Test from Settings', new Date().toISOString()]);
    return { opened: true };
  }));
  api.get('/drawer/ports', auth('settings'), h(async () => ({ driver: drawer.driver(), ports: await drawer.listPorts() })));
  api.get('/drawer/log', auth('settings', 'reports'), h(() => all('SELECT * FROM drawer_log ORDER BY id DESC LIMIT 50')));

  // ---------- Reports ----------
  api.get('/reports/summary', auth('reports'), h(req => {
    const { from, to } = range(req.query), p = [from, to];
    const w = "status='completed' AND created_at>=? AND created_at<?";
    return {
      totals: get(`SELECT COUNT(*) count, COALESCE(SUM(total),0) total, COALESCE(SUM(tax),0) tax, COALESCE(SUM(discount),0) discount FROM sales WHERE ${w}`, p),
      byMethod: all(`SELECT method, COUNT(*) count, ROUND(SUM(total-COALESCE(redeem_value,0)),2) total FROM sales WHERE ${w} AND total-COALESCE(redeem_value,0)>0.004 GROUP BY method
                     UNION ALL SELECT 'loyalty points', COUNT(*), ROUND(SUM(redeem_value),2) FROM sales WHERE ${w} AND redeem_value>0 HAVING COUNT(*)>0 ORDER BY 3 DESC`, [...p, ...p]),
      byCashier: all(`SELECT cashier, COUNT(*) count, SUM(total) total FROM sales WHERE ${w} GROUP BY cashier ORDER BY total DESC`, p),
      top: all(`SELECT i.name, SUM(i.qty) qty, SUM(i.line_total) revenue FROM sale_items i JOIN sales s ON s.id=i.sale_id
                WHERE s.status='completed' AND s.created_at>=? AND s.created_at<? GROUP BY i.name ORDER BY revenue DESC LIMIT 10`, p),
      customers: get(`SELECT COUNT(DISTINCT customer_id) shoppers, COALESCE(SUM(points_earned),0) earned, COALESCE(SUM(points_redeemed),0) redeemed
                      FROM sales WHERE ${w} AND customer_id IS NOT NULL`, p),
      lowStock: all('SELECT id, name, emoji, image, stock, low_stock FROM products WHERE active=1 AND stock<=low_stock ORDER BY stock LIMIT 25'),
    };
  }));

  // ---------- Users & roles ----------
  api.get('/users', auth('users', 'timeclock'), h(() =>
    all('SELECT id,name,username,role,hourly_rate,active,must_change,(pin_hash IS NOT NULL) has_pin,created_at FROM users ORDER BY active DESC, name')));
  api.post('/users', auth('users'), h(req => {
    const b = req.body, username = String(b.username || '').trim().toLowerCase();
    if (!b.name || !username) throw fail(400, 'Name and username are required.');
    if (String(b.password || '').length < 6) throw fail(400, 'Password must be at least 6 characters.');
    if (!get('SELECT name FROM roles WHERE name=?', [b.role])) throw fail(400, 'Choose a valid role.');
    const { id } = run('INSERT INTO users(name,username,password_hash,pin_hash,role,hourly_rate,must_change) VALUES(?,?,?,?,?,?,1)',
      [String(b.name).trim(), username, bcrypt.hashSync(String(b.password), 10), b.pin ? validPin(b.pin) : null, b.role, r2(b.hourly_rate || 0)]);
    return { id };
  }));
  api.put('/users/:id', auth('users'), h(req => {
    const u = get('SELECT * FROM users WHERE id=?', [req.params.id]);
    if (!u) throw fail(404, 'Employee not found.');
    const b = req.body, self = u.id === req.user.id;
    const role = b.role ?? u.role, active = b.active === undefined ? u.active : (b.active && b.active !== '0' ? 1 : 0);
    if (!get('SELECT name FROM roles WHERE name=?', [role])) throw fail(400, 'Choose a valid role.');
    if (self && (!active || !permsFor(role).includes('users'))) throw fail(400, "You can't deactivate yourself or remove your own admin access.");
    run('UPDATE users SET name=?, role=?, hourly_rate=?, active=? WHERE id=?', [String(b.name ?? u.name).trim(), role, r2(b.hourly_rate ?? u.hourly_rate), active, u.id]);
    if (b.password) {
      if (String(b.password).length < 6) throw fail(400, 'Password must be at least 6 characters.');
      run('UPDATE users SET password_hash=?, must_change=? WHERE id=?', [bcrypt.hashSync(String(b.password), 10), self ? 0 : 1, u.id]);
    }
    if (b.pin !== undefined) run('UPDATE users SET pin_hash=? WHERE id=?', [b.pin === '' ? null : validPin(b.pin), u.id]);
    return { ok: true };
  }));
  api.delete('/users/:id', auth('users'), h(req => {
    const id = Number(req.params.id);
    if (id === req.user.id) throw fail(400, "You can't delete your own account.");
    if (get('SELECT id FROM time_entries WHERE user_id=? LIMIT 1', [id])) throw fail(409, 'This employee has time-clock history. Deactivate them instead to keep payroll records.');
    run('DELETE FROM users WHERE id=?', [id]);
    return { ok: true };
  }));
  api.get('/roles', auth('users'), h(() => ({
    permissions: db.PERMISSIONS,
    roles: all('SELECT * FROM roles ORDER BY name').map(r => ({ name: r.name, permissions: JSON.parse(r.permissions) })),
  })));
  const cleanPerms = p => (Array.isArray(p) ? p : []).filter(x => db.PERMISSIONS.includes(x));
  api.post('/roles', auth('users'), h(req => {
    const name = String(req.body.name || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,30}$/.test(name)) throw fail(400, 'Role names use 2–30 letters, numbers, - or _.');
    run('INSERT INTO roles(name,permissions) VALUES(?,?)', [name, JSON.stringify(cleanPerms(req.body.permissions))]);
    return { ok: true };
  }));
  api.put('/roles/:name', auth('users'), h(req => {
    if (req.params.name === 'admin') throw fail(400, 'The admin role always has every permission.');
    run('UPDATE roles SET permissions=? WHERE name=?', [JSON.stringify(cleanPerms(req.body.permissions)), req.params.name]);
    return { ok: true };
  }));
  api.delete('/roles/:name', auth('users'), h(req => {
    if (['admin', 'manager', 'cashier'].includes(req.params.name)) throw fail(400, 'Built-in roles can be edited but not deleted.');
    if (get('SELECT id FROM users WHERE role=? LIMIT 1', [req.params.name])) throw fail(409, 'Move employees off this role before deleting it.');
    run('DELETE FROM roles WHERE name=?', [req.params.name]);
    return { ok: true };
  }));

  // ---------- Time clock & payroll ----------
  api.post('/timeclock/punch', h(req => {
    guard(req.ip);
    const pin = String(req.body.pin || '');
    const u = /^\d{4,8}$/.test(pin) && get('SELECT id, name FROM users WHERE pin_hash=? AND active=1', [db.hashPin(pin)]);
    if (!u) { miss(req.ip); throw fail(401, 'PIN not recognized.'); }
    attempts.delete(req.ip);
    const open = get('SELECT * FROM time_entries WHERE user_id=? AND clock_out IS NULL ORDER BY id DESC LIMIT 1', [u.id]);
    const now = new Date().toISOString();
    const weekStart = new Date(); weekStart.setHours(0, 0, 0, 0); weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const weekMinutes = () => all('SELECT clock_in, clock_out FROM time_entries WHERE user_id=? AND clock_in>=?', [u.id, weekStart.toISOString()])
      .reduce((a, e) => a + (new Date(e.clock_out || now) - new Date(e.clock_in)) / 60000, 0);
    if (req.body.action === 'in') {
      if (open) throw fail(409, `${u.name} is already clocked in (since ${new Date(open.clock_in).toLocaleTimeString()}).`);
      run('INSERT INTO time_entries(user_id, clock_in) VALUES(?,?)', [u.id, now]);
      db.saveNow();
      return { action: 'in', name: u.name, time: now, weekMinutes: Math.round(weekMinutes()) };
    }
    if (req.body.action === 'out') {
      if (!open) throw fail(409, `${u.name} isn't clocked in.`);
      run('UPDATE time_entries SET clock_out=? WHERE id=?', [now, open.id]);
      db.saveNow();
      return { action: 'out', name: u.name, time: now, clockIn: open.clock_in, minutes: Math.round((new Date(now) - new Date(open.clock_in)) / 60000), weekMinutes: Math.round(weekMinutes()) };
    }
    throw fail(400, 'Choose clock in or clock out.');
  }));
  api.get('/timeclock/entries', auth('timeclock'), h(req => {
    const { from, to } = range(req.query);
    return all(`SELECT t.*, u.name FROM time_entries t JOIN users u ON u.id=t.user_id
                WHERE (t.clock_in>=? AND t.clock_in<?) OR t.clock_out IS NULL ORDER BY t.clock_in DESC`, [from, to]);
  }));
  const checkTimes = (i, o) => {
    if (isNaN(Date.parse(i)) || (o && isNaN(Date.parse(o)))) throw fail(400, 'Enter valid dates and times.');
    if (o && new Date(o) <= new Date(i)) throw fail(400, 'Clock-out must be after clock-in.');
  };
  api.post('/timeclock/entries', auth('timeclock'), h(req => {
    const { user_id, clock_in, clock_out } = req.body;
    checkTimes(clock_in, clock_out);
    return run('INSERT INTO time_entries(user_id,clock_in,clock_out) VALUES(?,?,?)', [user_id, clock_in, clock_out || null]);
  }));
  api.put('/timeclock/entries/:id', auth('timeclock'), h(req => {
    const { clock_in, clock_out } = req.body;
    checkTimes(clock_in, clock_out);
    run('UPDATE time_entries SET clock_in=?, clock_out=? WHERE id=?', [clock_in, clock_out || null, req.params.id]);
    return { ok: true };
  }));
  api.delete('/timeclock/entries/:id', auth('timeclock'), h(req => { run('DELETE FROM time_entries WHERE id=?', [req.params.id]); return { ok: true }; }));
  api.get('/timeclock/payroll', auth('timeclock'), h(req => {
    const { from, to } = range(req.query);
    const otAfter = Number(db.getSetting('overtime_after')) || 40;
    const byUser = {};
    for (const e of all(`SELECT t.*, u.name, u.hourly_rate FROM time_entries t JOIN users u ON u.id=t.user_id
                         WHERE t.clock_in>=? AND t.clock_in<? ORDER BY t.clock_in`, [from, to])) {
      const hrs = Math.max(0, (new Date(e.clock_out || Date.now()) - new Date(e.clock_in)) / 36e5);
      const u = (byUser[e.user_id] ||= { user_id: e.user_id, name: e.name, rate: e.hourly_rate, hours: 0, shifts: 0, open: 0, weeks: {} });
      u.hours += hrs; u.shifts++; if (!e.clock_out) u.open++;
      const wk = weekKey(e.clock_in); u.weeks[wk] = (u.weeks[wk] || 0) + hrs;
    }
    return Object.values(byUser).map(u => {
      const overtime = Object.values(u.weeks).reduce((a, x) => a + Math.max(0, x - otAfter), 0);
      const regular = u.hours - overtime;
      return { user_id: u.user_id, name: u.name, rate: u.rate, shifts: u.shifts, open: u.open, hours: r2(u.hours), regular: r2(regular), overtime: r2(overtime), pay: r2(regular * u.rate + overtime * u.rate * 1.5) };
    });
  }));

  // ---------- Settings, backup ----------
  api.get('/settings', auth(), h(() => db.getSettings()));
  api.put('/settings', auth('settings'), h(req => {
    tx(() => Object.keys(db.DEFAULT_SETTINGS).forEach(k => {
      if (k !== 'receipt_logo' && req.body[k] !== undefined) db.setSetting(k, String(req.body[k]).slice(0, 1000));
    }));
    io.emit('media:changed');
    return db.getSettings();
  }));
  api.post('/settings/logo', auth('settings'), upload.single('file'), h(req => {
    if (!req.file || !/^image\/(png|jpeg)$/.test(req.file.mimetype)) throw fail(400, 'Upload a PNG (best for thermal printers) or JPG logo.');
    db.setSetting('receipt_logo', req.file.filename);
    return { receipt_logo: req.file.filename };
  }));
  api.get('/backup', auth('settings'), h((req, res) => {
    db.saveNow();
    res.download(db.DB_FILE, `swiftpos-backup-${new Date().toISOString().slice(0, 10)}.sqlite`);
  }));

  // ---------- Customer-display media ----------
  api.get('/media', auth('media'), h(() => all('SELECT * FROM media ORDER BY sort, id')));
  api.post('/media', auth('media'), upload.array('files', 20), h(req => {
    if (!req.files?.length) throw fail(400, 'Choose image or video files to upload.');
    const maxSort = get('SELECT COALESCE(MAX(sort),0) m FROM media').m;
    req.files.forEach((f, i) => run('INSERT INTO media(filename,original,mime,duration,sort) VALUES(?,?,?,?,?)',
      [f.filename, f.originalname, f.mimetype, Number(req.body.duration) || 0, maxSort + i + 1]));
    io.emit('media:changed');
    return { added: req.files.length };
  }));
  api.put('/media/:id', auth('media'), h(req => {
    const m = get('SELECT * FROM media WHERE id=?', [req.params.id]);
    if (!m) throw fail(404, 'Slide not found.');
    run('UPDATE media SET duration=?, sort=?, active=? WHERE id=?', [Number(req.body.duration ?? m.duration) || 0, Number(req.body.sort ?? m.sort) || 0, req.body.active === undefined ? m.active : (req.body.active ? 1 : 0), m.id]);
    io.emit('media:changed');
    return { ok: true };
  }));
  api.delete('/media/:id', auth('media'), h(req => {
    const m = get('SELECT * FROM media WHERE id=?', [req.params.id]);
    if (m) { fs.rm(path.join(db.UPLOAD_DIR, path.basename(m.filename)), { force: true }, () => {}); run('DELETE FROM media WHERE id=?', [m.id]); }
    io.emit('media:changed');
    return { ok: true };
  }));

  return api;
};
