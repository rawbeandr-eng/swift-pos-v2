// ESC/POS receipt generator for 80mm (48 col / 576 dots) and 58mm (32 col / 384 dots) thermal printers.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { PNG } = require('pngjs');
const { UPLOAD_DIR } = require('./db');

const ESC = 0x1b, GS = 0x1d;
const ascii = s => String(s ?? '').normalize('NFKD').replace(/[^\x20-\x7e\n]/g, '');

class EscPos {
  constructor() { this.parts = []; }
  raw(...bytes) { this.parts.push(Buffer.from(bytes.flat())); return this; }
  buf(b) { this.parts.push(b); return this; }
  text(s) { return this.buf(Buffer.from(ascii(s), 'latin1')); }
  line(s = '') { return this.text(s + '\n'); }
  init() { return this.raw(ESC, 0x40); }
  align(n) { return this.raw(ESC, 0x61, n); }            // 0 left, 1 center, 2 right
  bold(on) { return this.raw(ESC, 0x45, on ? 1 : 0); }
  size(w, h) { return this.raw(GS, 0x21, ((w - 1) << 4) | (h - 1)); }
  feed(n) { return this.raw(ESC, 0x64, n); }
  cut() { return this.raw(GS, 0x56, 0x42, 0x00); }      // feed + partial cut
  drawer() { return this.raw(ESC, 0x70, 0x00, 0x19, 0xfa); }
  qr(data) {
    const d = Buffer.from(ascii(data), 'latin1'), len = d.length + 3;
    return this.raw(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0)   // model 2
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, 6)                  // module size
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31)               // error correction M
      .raw(GS, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30).buf(d)
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30);              // print
  }
  code128(data) {
    const d = Buffer.from('{B' + ascii(data), 'latin1');
    return this.raw(GS, 0x68, 70).raw(GS, 0x77, 2).raw(GS, 0x48, 2).raw(GS, 0x6b, 73, d.length).buf(d);
  }
  // Raster logo (GS v 0) from a PNG, scaled to fit and thresholded to black/white.
  image(file, maxDots) {
    const png = PNG.sync.read(fs.readFileSync(file));
    const scale = Math.min(1, maxDots / png.width, 200 / png.height);
    const w = Math.max(1, Math.floor(png.width * scale)), h = Math.max(1, Math.floor(png.height * scale));
    const bw = Math.ceil(w / 8), out = Buffer.alloc(bw * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (Math.floor(y / scale) * png.width + Math.floor(x / scale)) * 4;
        const a = png.data[i + 3] / 255;
        const lum = (0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2]) * a + 255 * (1 - a);
        if (lum < 128) out[y * bw + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    return this.raw(GS, 0x76, 0x30, 0, bw & 0xff, bw >> 8, h & 0xff, h >> 8).buf(out);
  }
  build() { return Buffer.concat(this.parts); }
}

function wrap(text, cols) {
  const lines = [];
  for (const para of ascii(text).split('\n')) {
    let cur = '';
    for (const word of para.split(/\s+/)) {
      if ((cur + ' ' + word).trim().length > cols) { if (cur) lines.push(cur); cur = word; }
      else cur = (cur + ' ' + word).trim();
    }
    lines.push(cur);
  }
  return lines;
}

// Every element can be switched on/off in Settings → Receipt (show_* keys; missing = shown).
function buildReceipt(sale, items, s, customer = null) {
  const on = k => s[k] !== '0';
  const narrow = s.receipt_width === '58';
  const cols = narrow ? 32 : 48, dots = narrow ? 384 : 576;
  const m = n => s.currency + Number(n || 0).toFixed(2);
  const lr = (l, r) => { l = ascii(l); r = ascii(r); return l.slice(0, cols - r.length - 1).padEnd(cols - r.length) + r; };
  const rule = '-'.repeat(cols);
  const p = new EscPos().init();

  if (sale.method === 'cash' && s.open_drawer === '1' && sale.status !== 'void') p.drawer();
  p.align(1);
  if (on('show_logo') && /\.png$/i.test(s.receipt_logo)) {
    try { p.image(path.join(UPLOAD_DIR, path.basename(s.receipt_logo)), Math.floor(dots * 0.6)).line(); } catch { /* skip bad logo */ }
  }
  if (on('show_store_name')) p.bold(true).size(1, 2).line(s.store_name).size(1, 1).bold(false);
  if (on('show_address')) wrap(s.store_address, cols).forEach(l => p.line(l));
  if (on('show_phone') && s.store_phone) p.line('Tel: ' + s.store_phone);
  if (on('show_header') && s.receipt_header) { p.line(); wrap(s.receipt_header, cols).forEach(l => p.line(l)); }
  if (sale.status === 'void') p.bold(true).size(2, 2).line('*** VOID ***').size(1, 1).bold(false);

  p.align(0).line(rule);
  const meta = [['show_receipt_no', 'Receipt', sale.receipt_no], ['show_date', 'Date', new Date(sale.created_at).toLocaleString()],
    ['show_cashier', 'Cashier', sale.cashier], ['show_register', 'Register', sale.register_id],
    ['show_customer', 'Customer', sale.customer_name]].filter(([k, , v]) => on(k) && v);
  meta.forEach(([, l, v]) => p.line(lr(l, String(v))));
  if (meta.length) p.line(rule);

  for (const it of items) {
    const name = ascii(it.name) + (it.taxable ? '' : ' (NT)');
    const total = m(it.line_total);
    const detailed = on('show_unit_price') && it.qty !== 1;
    if (!detailed && name.length + total.length < cols) p.line(lr(it.qty !== 1 ? `${it.qty} x ${name}` : name, total));
    else { p.line(name.slice(0, cols)); p.line(lr(detailed ? `  ${it.qty} x ${m(it.price)}` : '', total)); }
    if (on('show_sku') && it.sku) p.line('  SKU ' + it.sku);
  }
  p.line(rule);
  if (on('show_item_count')) p.line(lr('Items', String(items.reduce((a, i) => a + i.qty, 0))));
  if (on('show_subtotal')) p.line(lr('Subtotal', m(sale.subtotal)));
  if (on('show_discount') && sale.discount > 0) p.line(lr('Discount', '-' + m(sale.discount)));
  if (on('show_tax')) p.line(lr(on('show_tax_rate') ? `${s.tax_label} (${s.tax_rate}%)` : s.tax_label, m(sale.tax)));
  p.bold(true).size(1, 2).line(lr('TOTAL', m(sale.total))).size(1, 1).bold(false);
  if (on('show_tender')) {
    if (sale.redeem_value > 0) p.line(lr(`Paid with points (${sale.points_redeemed})`, m(sale.redeem_value)));
    if (sale.method !== 'loyalty') {
      p.line(lr('Paid by', sale.method.toUpperCase()));
      if (sale.method === 'cash') p.line(lr('Tendered', m(sale.tendered))).line(lr('Change', m(sale.change_due)));
      else if (sale.redeem_value > 0) p.line(lr('Amount charged', m(sale.total - sale.redeem_value)));
    }
  }
  if (on('show_loyalty') && sale.customer_id && (sale.points_earned || sale.points_redeemed || customer)) {
    p.line(rule);
    if (sale.points_earned) p.line(lr('Points earned', '+' + sale.points_earned));
    if (customer) p.line(lr('Points balance', String(customer.points)));
  }
  if (on('show_note') && sale.note) { p.line(rule); wrap('Note: ' + sale.note, cols).forEach(l => p.line(l)); }
  p.line(rule).align(1);
  if (on('show_footer') && s.receipt_footer) wrap(s.receipt_footer, cols).forEach(l => p.line(l));
  if (on('show_code') && s.receipt_code !== 'none') {
    p.line();
    if (s.receipt_code === 'code128') p.code128(sale.receipt_no).line();
    else p.qr(sale.receipt_no).line().line(sale.receipt_no);
  }
  return p.feed(4).cut().build();
}

function printNetwork(buffer, host, port = 9100) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port: Number(port) || 9100 }, () => sock.end(buffer));
    sock.setTimeout(5000, () => { sock.destroy(); reject(new Error(`Printer at ${host}:${port} didn't respond.`)); });
    sock.on('error', e => reject(new Error(`Can't reach printer at ${host}:${port} (${e.code || e.message}).`)));
    sock.on('close', hadErr => { if (!hadErr) resolve(); });
  });
}

module.exports = { buildReceipt, printNetwork };
