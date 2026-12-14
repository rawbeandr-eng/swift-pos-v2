// Embedded SQLite (sql.js / WebAssembly): no native build, works in Node and Electron alike.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');
const bcrypt = require('bcryptjs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'swiftpos.sqlite');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

const PERMISSIONS = ['pos', 'products', 'sales', 'customers', 'reports', 'users', 'timeclock', 'media', 'settings'];
const DEFAULT_ROLES = {
  admin: PERMISSIONS,
  manager: ['pos', 'products', 'sales', 'customers', 'reports', 'timeclock', 'media'],
  cashier: ['pos'],
};

const DEFAULT_SETTINGS = {
  store_name: 'SwiftPOS Pro', store_address: '123 Main Street, Your City', store_phone: '(555) 123-4567',
  currency: '$', tax_rate: '10', tax_label: 'Sales Tax',
  receipt_header: 'Thank you for shopping with us!',
  receipt_footer: 'Returns accepted within 30 days with this receipt.',
  receipt_width: '80', receipt_font: '12', receipt_logo: '', receipt_code: 'qrcode',
  // Receipt elements: '1' = print, '0' = hide
  show_logo: '1', show_store_name: '1', show_address: '1', show_phone: '1', show_header: '1', show_receipt_no: '1', show_date: '1',
  show_cashier: '1', show_register: '1', show_customer: '1', show_sku: '0', show_unit_price: '1', show_item_count: '1',
  show_subtotal: '1', show_discount: '1', show_tax: '1', show_tax_rate: '1', show_tender: '1', show_loyalty: '1', show_note: '1', show_footer: '1', show_code: '1',
  loyalty_enabled: '1', points_per_unit: '1', redeem_points: '100', redeem_dollars: '1', min_redeem: '100',
  printer_ip: '', printer_port: '9100', open_drawer: '0',
  drawer_port: '', drawer_baud: '9600', drawer_command: '1B 70 00 19 FA', drawer_signal: 'bytes', drawer_when: 'all', drawer_register: '1', auto_print: '0', desktop_printer: '',
  display_welcome: 'Welcome! Your items will appear here.', display_thanks: 'Thank you! See you again soon.',
  slide_seconds: '6', overtime_after: '40',
  require_shift: '1', default_float: '100', shift_kick: '1',
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS roles (name TEXT PRIMARY KEY, permissions TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, pin_hash TEXT UNIQUE, role TEXT NOT NULL DEFAULT 'cashier',
  hourly_rate REAL DEFAULT 0, active INTEGER DEFAULT 1, must_change INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sku TEXT UNIQUE, category TEXT DEFAULT 'General',
  price REAL NOT NULL DEFAULT 0, cost REAL DEFAULT 0, stock REAL DEFAULT 0, low_stock REAL DEFAULT 5,
  taxable INTEGER DEFAULT 1, emoji TEXT DEFAULT '📦', active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_no TEXT UNIQUE, user_id INTEGER, cashier TEXT, register_id TEXT,
  subtotal REAL, discount REAL, tax REAL, total REAL, method TEXT, tendered REAL, change_due REAL,
  note TEXT, status TEXT DEFAULT 'completed', created_at TEXT);
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL, product_id INTEGER, name TEXT, sku TEXT,
  qty REAL, price REAL, line_total REAL, taxable INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, clock_in TEXT NOT NULL, clock_out TEXT);
CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY AUTOINCREMENT, filename TEXT, original TEXT, mime TEXT,
  duration INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT UNIQUE, email TEXT, birthday TEXT, notes TEXT,
  points INTEGER DEFAULT 0, total_spent REAL DEFAULT 0, visits INTEGER DEFAULT 0, last_visit TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, change INTEGER NOT NULL, balance INTEGER, reason TEXT,
  sale_id INTEGER, user_name TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS drawer_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, register_id TEXT, user_name TEXT, reason TEXT, sale_id INTEGER, ok INTEGER, error TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS categories (name TEXT PRIMARY KEY, min_age INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, register_id TEXT NOT NULL, user_id INTEGER, user_name TEXT, opened_at TEXT NOT NULL, opening_cash REAL DEFAULT 0,
  open_note TEXT, closed_at TEXT, closed_by TEXT, counted_cash REAL, expected_cash REAL, variance REAL, close_note TEXT,
  sales_total REAL, sales_count INTEGER, status TEXT DEFAULT 'open');
CREATE TABLE IF NOT EXISTS shift_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shift_id INTEGER NOT NULL, type TEXT NOT NULL, amount REAL NOT NULL, reason TEXT, user_name TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS idx_shifts_open ON shifts(register_id, status);
CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
CREATE INDEX IF NOT EXISTS idx_items_sale ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_time_user ON time_entries(user_id, clock_in);
CREATE INDEX IF NOT EXISTS idx_ledger_customer ON loyalty_ledger(customer_id);
`;

// Columns added after v1. Each is added only if missing, so existing databases upgrade in place.
const MIGRATIONS = [
  ['products', 'image', 'TEXT'],
  ['sale_items', 'category', 'TEXT'],
  ['sales', 'customer_id', 'INTEGER'], ['sales', 'customer_name', 'TEXT'],
  ['sales', 'shift_id', 'INTEGER'], ['sales', 'age_min', 'INTEGER'], ['sales', 'age_verified_by', 'TEXT'], ['sales', 'age_method', 'TEXT'], ['sales', 'redeem_auth', 'TEXT'],
  ['products', 'min_age', 'INTEGER'], ['sale_items', 'min_age', 'INTEGER'], ['customers', 'pin_hash', 'TEXT'],
  ['sales', 'points_earned', 'INTEGER DEFAULT 0'], ['sales', 'points_redeemed', 'INTEGER DEFAULT 0'], ['sales', 'redeem_value', 'REAL DEFAULT 0'],
];
function migrate() {
  for (const [table, col, type] of MIGRATIONS) {
    if (!all(`PRAGMA table_info(${table})`).some(c => c.name === col)) db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customer_id)');
  run('INSERT OR IGNORE INTO categories(name) SELECT DISTINCT category FROM products WHERE category IS NOT NULL');
  if (!getSetting('migr_redeem_rate')) { // old installs stored "value of one point"; convert to "N points = $M"
    const old = Number(getSetting('point_value'));
    if (old > 0 && Math.abs(old - 0.01) > 1e-9) { setSetting('redeem_points', '1'); setSetting('redeem_dollars', String(old)); }
    setSetting('migr_redeem_rate', '1');
  }
  if (!getSetting('migr_customers_perm')) { // give existing manager roles the new customers permission once
    const m = get("SELECT permissions FROM roles WHERE name='manager'");
    if (m) { const p = JSON.parse(m.permissions); if (!p.includes('customers')) run("UPDATE roles SET permissions=? WHERE name='manager'", [JSON.stringify([...p, 'customers'])]); }
    setSetting('migr_customers_perm', '1');
  }
}

const SAMPLE_PRODUCTS = [
  ['Organic Milk 1L', '1001', 'Grocery', 3.99, 24, '🥛'], ['Sourdough Bread', '1002', 'Bakery', 4.5, 12, '🍞'],
  ['Avocado', '1003', 'Produce', 1.5, 45, '🥑'], ['Espresso Beans 500g', '1004', 'Beverages', 12.99, 8, '☕'],
  ['Dark Chocolate 85%', '1005', 'Snacks', 2.99, 30, '🍫'], ['Organic Eggs (Dozen)', '1006', 'Grocery', 5.49, 18, '🥚'],
  ['Orange Juice 1L', '1007', 'Beverages', 4.25, 15, '🍊'], ['Whole Wheat Pasta', '1008', 'Grocery', 2.49, 40, '🍝'],
];

let db, saveTimer;
const clean = (p = []) => p.map(v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));

function all(sql, params) {
  const stmt = db.prepare(sql);
  stmt.bind(clean(params));
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}
const get = (sql, params) => all(sql, params)[0];
function run(sql, params) {
  db.run(sql, clean(params));
  const changes = db.getRowsModified();
  const id = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
  scheduleSave();
  return { id, changes };
}
function tx(fn) {
  db.run('BEGIN');
  try { const out = fn(); db.run('COMMIT'); scheduleSave(); return out; }
  catch (e) { db.run('ROLLBACK'); throw e; }
}
// Throttled (not debounced): a steady stream of writes can never postpone saving indefinitely.
function scheduleSave() { if (!saveTimer) saveTimer = setTimeout(saveNow, 200); }
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!db) return;
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, Buffer.from(db.export()));
  fs.renameSync(tmp, DB_FILE); // atomic replace so a crash never leaves a half-written file
}

const getSetting = k => get('SELECT value FROM settings WHERE key=?', [k])?.value;
function getSettings() {
  const out = {};
  all('SELECT key, value FROM settings').forEach(r => { if (r.key !== 'secret' && !r.key.startsWith('migr_')) out[r.key] = r.value; });
  // Derived: dollar value of a single point, from "N points = $M".
  out.point_value = String((Number(out.redeem_dollars) || 0) / (Number(out.redeem_points) || 1));
  return out;
}
const setSetting = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [k, String(v)]);
// PINs use a keyed HMAC so they can be looked up (PIN-only clock-in) and kept unique, without storing them in plain text.
const hashPin = pin => crypto.createHmac('sha256', getSetting('secret')).update(String(pin)).digest('hex');

async function init() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const SQL = await initSqlJs();
  db = fs.existsSync(DB_FILE) ? new SQL.Database(fs.readFileSync(DB_FILE)) : new SQL.Database();
  db.exec(SCHEMA);
  migrate();
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) run('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)', [k, v]);
  if (!getSetting('secret')) setSetting('secret', crypto.randomBytes(32).toString('hex'));
  for (const [name, perms] of Object.entries(DEFAULT_ROLES)) run('INSERT OR IGNORE INTO roles(name,permissions) VALUES(?,?)', [name, JSON.stringify(perms)]);
  run('UPDATE roles SET permissions=? WHERE name=?', [JSON.stringify(PERMISSIONS), 'admin']); // admin always has everything
  if (!get('SELECT id FROM users LIMIT 1')) {
    run('INSERT INTO users(name,username,password_hash,role,must_change) VALUES(?,?,?,?,1)',
      ['Administrator', 'admin', bcrypt.hashSync('admin123', 10), 'admin']);
  }
  if (!get('SELECT id FROM products LIMIT 1')) {
    SAMPLE_PRODUCTS.forEach(p => run('INSERT INTO products(name,sku,category,price,stock,emoji) VALUES(?,?,?,?,?,?)', p));
  }
  run('INSERT OR IGNORE INTO categories(name) SELECT DISTINCT category FROM products WHERE category IS NOT NULL');
  saveNow();
}

module.exports = {
  init, all, get, run, tx, saveNow, getSetting, getSettings, setSetting, hashPin,
  DATA_DIR, DB_FILE, UPLOAD_DIR, PERMISSIONS, DEFAULT_SETTINGS,
};
