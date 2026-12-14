// Shift and day reports: one aggregation used for the on-screen summary, the closing snapshot and the PDFs.
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { all, get, UPLOAD_DIR } = require('./db');

const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const sum = (arr, k) => r2(arr.reduce((a, x) => a + (Number(x[k]) || 0), 0));
function group(rows, key, fields) {
  const m = new Map();
  for (const r of rows) {
    const k = r[key] ?? '—';
    const g = m.get(k) || { [key]: k, count: 0, ...Object.fromEntries(fields.map(f => [f, 0])) };
    g.count++; fields.forEach(f => { g[f] = r2(g[f] + (Number(r[f]) || 0)); });
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => (b[fields[0]] || 0) - (a[fields[0]] || 0));
}

// where: SQL on the sales table (aliased s), e.g. "s.shift_id=?" or "s.created_at>=? AND s.created_at<?"
function summarize(where, params) {
  const sales = all(`SELECT s.*, (SELECT SUM(qty) FROM sale_items WHERE sale_id=s.id) item_count FROM sales s WHERE ${where} ORDER BY s.id`, params);
  const done = sales.filter(s => s.status === 'completed'), voided = sales.filter(s => s.status !== 'completed');
  const itemWhere = `s.status='completed' AND ${where}`;
  return {
    sales,
    totals: {
      count: done.length, gross: sum(done, 'subtotal'), discount: sum(done, 'discount'), redeemed: sum(done, 'redeem_value'),
      tax: sum(done, 'tax'), net: sum(done, 'total'), average: done.length ? r2(sum(done, 'total') / done.length) : 0,
      items: r2(done.reduce((a, s) => a + (s.item_count || 0), 0)),
      voidCount: voided.length, voidTotal: sum(voided, 'total'),
      customers: new Set(done.filter(s => s.customer_id).map(s => s.customer_id)).size,
      pointsEarned: sum(done, 'points_earned'), pointsRedeemed: sum(done, 'points_redeemed'),
      cashSales: r2(done.filter(s => s.method === 'cash').reduce((a, s) => a + s.total - (s.redeem_value || 0), 0)),
      pointsPaid: sum(done, 'redeem_value'),
    },
    // Money by tender; points used as payment show as their own line.
    byMethod: group(done.flatMap(s => [
      ...(s.total - (s.redeem_value || 0) > 0.004 ? [{ method: s.method, total: s.total - (s.redeem_value || 0) }] : []),
      ...(s.redeem_value > 0 ? [{ method: 'loyalty points', total: s.redeem_value }] : []),
    ]), 'method', ['total']),
    byCashier: group(done, 'cashier', ['total']),
    byCategory: all(`SELECT COALESCE(NULLIF(i.category,''), p.category, 'Uncategorized') category, SUM(i.qty) qty, ROUND(SUM(i.line_total),2) revenue
                     FROM sale_items i JOIN sales s ON s.id=i.sale_id LEFT JOIN products p ON p.id=i.product_id WHERE ${itemWhere}
                     GROUP BY 1 ORDER BY revenue DESC`, params),
    items: all(`SELECT i.name, i.sku, SUM(i.qty) qty, ROUND(SUM(i.line_total),2) revenue FROM sale_items i JOIN sales s ON s.id=i.sale_id
                WHERE ${itemWhere} GROUP BY i.name, i.sku ORDER BY revenue DESC`, params),
  };
}

function shiftSummary(shiftId) {
  const shift = get('SELECT * FROM shifts WHERE id=?', [shiftId]);
  if (!shift) return null;
  const end = shift.closed_at || new Date().toISOString();
  const data = summarize('s.shift_id=?', [shift.id]);
  const movements = all('SELECT * FROM shift_movements WHERE shift_id=? ORDER BY id', [shift.id]);
  const paidIn = sum(movements.filter(m => m.type === 'in'), 'amount'), paidOut = sum(movements.filter(m => m.type === 'out'), 'amount');
  const expected = r2(shift.opening_cash + data.totals.cashSales + paidIn - paidOut);
  return {
    shift, ...data, movements,
    cash: { opening: shift.opening_cash, cashSales: data.totals.cashSales, paidIn, paidOut, expected,
      counted: shift.counted_cash, variance: shift.counted_cash == null ? null : r2(shift.counted_cash - expected) },
    drawer: all("SELECT * FROM drawer_log WHERE register_id=? AND created_at>=? AND created_at<=? AND reason NOT LIKE '%(skipped)' ORDER BY id", [shift.register_id, shift.opened_at, end]),
  };
}

function daySummary(from, to) {
  const data = summarize('s.created_at>=? AND s.created_at<?', [from, to]);
  return {
    ...data,
    shifts: all(`SELECT * FROM shifts WHERE (opened_at>=? AND opened_at<?) OR (closed_at>=? AND closed_at<?) OR (status='open' AND opened_at<?) ORDER BY opened_at`,
      [from, to, from, to, to]),
    drawer: all("SELECT * FROM drawer_log WHERE created_at>=? AND created_at<? AND reason NOT LIKE '%(skipped)' ORDER BY id", [from, to]),
  };
}

// ---------------- PDF ----------------
const text = s => String(s ?? '').normalize('NFKD').replace(/[^\x20-\x7e\xa0-\xff€\n]/g, '');
const C = { ink: '#16161a', muted: '#6b6b78', line: '#d9d9e0', head: '#f2f2f5', accent: '#b48a00', red: '#c0392b', green: '#1e8449' };

function makePdf(res, filename) {
  const doc = new PDFDocument({ size: 'LETTER', margin: 40, bufferPages: true, info: { Title: filename } });
  res.type('application/pdf').attachment(filename);
  doc.pipe(res);
  return doc;
}
const bottom = doc => doc.page.height - doc.page.margins.bottom - 20;
const ensure = (doc, h) => { if (doc.y + h > bottom(doc)) doc.addPage(); };

function header(doc, s, title, subtitle) {
  const x = doc.page.margins.left, w = doc.page.width - x * 2;
  let logoW = 0;
  if (s.receipt_logo && /\.(png|jpe?g)$/i.test(s.receipt_logo)) {
    try { doc.image(path.join(UPLOAD_DIR, path.basename(s.receipt_logo)), x, 40, { fit: [60, 44] }); logoW = 70; } catch { /* skip */ }
  }
  doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(16).text(text(s.store_name), x + logoW, 42, { width: w - logoW });
  doc.font('Helvetica').fontSize(9).fillColor(C.muted).text(text([s.store_address, s.store_phone].filter(Boolean).join('  |  ')), x + logoW, doc.y, { width: w - logoW });
  doc.moveDown(0.8).font('Helvetica-Bold').fontSize(20).fillColor(C.ink).text(text(title), x, Math.max(doc.y, 92));
  if (subtitle) doc.font('Helvetica').fontSize(10).fillColor(C.muted).text(text(subtitle));
  doc.moveTo(x, doc.y + 6).lineTo(x + w, doc.y + 6).lineWidth(2).strokeColor(C.accent).stroke();
  doc.y += 16;
}

function section(doc, title) {
  ensure(doc, 95); // keep a heading together with the start of its table
  doc.moveDown(0.6).font('Helvetica-Bold').fontSize(12).fillColor(C.ink).text(text(title), doc.page.margins.left);
  doc.moveDown(0.3);
}

// Key/value grid, `cols` pairs per row.
function kv(doc, pairs, cols = 3) {
  const x0 = doc.page.margins.left, w = (doc.page.width - x0 * 2) / cols, rowH = 34;
  for (let i = 0; i < pairs.length; i += cols) {
    ensure(doc, rowH);
    const y = doc.y;
    pairs.slice(i, i + cols).forEach(([k, v, color], j) => {
      const x = x0 + j * w;
      doc.rect(x + 2, y, w - 4, rowH - 4).fill(C.head);
      doc.font('Helvetica').fontSize(8).fillColor(C.muted).text(text(k), x + 8, y + 5, { width: w - 16 });
      doc.font('Helvetica-Bold').fontSize(11).fillColor(color || C.ink).text(text(v), x + 8, y + 16, { width: w - 16, lineBreak: false, ellipsis: true });
    });
    doc.y = y + rowH;
  }
  doc.x = x0;
}

// cols: [{ label, w (fraction), align }]; rows: arrays of strings. Repeats the header on new pages.
function table(doc, cols, rows, empty = 'None') {
  const x0 = doc.page.margins.left, W = doc.page.width - x0 * 2, rowH = 16;
  const widths = cols.map(c => c.w * W);
  const drawHead = () => {
    const y = doc.y;
    doc.rect(x0, y, W, rowH + 2).fill(C.head);
    let x = x0;
    cols.forEach((c, i) => { doc.font('Helvetica-Bold').fontSize(8).fillColor(C.muted).text(text(c.label), x + 4, y + 5, { width: widths[i] - 8, align: c.align || 'left', lineBreak: false }); x += widths[i]; });
    doc.y = y + rowH + 2;
  };
  ensure(doc, rowH * 3);
  drawHead();
  if (!rows.length) { doc.font('Helvetica').fontSize(9).fillColor(C.muted).text(empty, x0 + 4, doc.y + 4); doc.y += 6; return; }
  rows.forEach((r, ri) => {
    if (doc.y + rowH > bottom(doc)) { doc.addPage(); drawHead(); }
    const y = doc.y;
    if (ri % 2) doc.rect(x0, y, W, rowH).fill('#fafafc');
    let x = x0;
    r.forEach((cell, i) => {
      const color = typeof cell === 'object' && cell ? cell.color : C.ink;
      const val = typeof cell === 'object' && cell ? cell.v : cell;
      doc.font('Helvetica').fontSize(8.5).fillColor(color).text(text(val), x + 4, y + 4, { width: widths[i] - 8, align: cols[i].align || 'left', lineBreak: false, ellipsis: true });
      x += widths[i];
    });
    doc.moveTo(x0, y + rowH).lineTo(x0 + W, y + rowH).lineWidth(0.5).strokeColor(C.line).stroke();
    doc.y = y + rowH;
  });
  doc.x = x0;
}

function footer(doc, s) {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    const keep = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing inside the bottom margin must not trigger an automatic new page
    const y = doc.page.height - 30;
    doc.font('Helvetica').fontSize(8).fillColor(C.muted)
      .text(`${text(s.store_name)}  |  Generated ${new Date().toLocaleString()}`, 40, y, { lineBreak: false })
      .text(`Page ${i + 1} of ${range.count}`, doc.page.width - 140, y, { width: 100, align: 'right', lineBreak: false });
    doc.page.margins.bottom = keep;
  }
}

function salesSections(doc, d, m) {
  const t = d.totals;
  section(doc, 'Sales summary');
  kv(doc, [['Transactions', t.count], ['Gross sales', m(t.gross)], ['Discounts', '-' + m(t.discount)],
    ['Paid with points', m(t.redeemed)], ['Tax collected', m(t.tax)], ['Net sales', m(t.net), C.accent],
    ['Average sale', m(t.average)], ['Items sold', t.items], ['Voided', `${t.voidCount} (${m(t.voidTotal)})`, t.voidCount ? C.red : null],
    ['Loyalty customers', t.customers], ['Points earned', t.pointsEarned], ['Points redeemed (pts)', t.pointsRedeemed]]);
  section(doc, 'Payment methods');
  table(doc, [{ label: 'Method', w: .5 }, { label: 'Sales', w: .2, align: 'right' }, { label: 'Total', w: .3, align: 'right' }],
    d.byMethod.map(r => [String(r.method).toUpperCase(), r.count, m(r.total)]), 'No sales.');
  section(doc, 'Sales by cashier');
  table(doc, [{ label: 'Cashier', w: .5 }, { label: 'Sales', w: .2, align: 'right' }, { label: 'Total', w: .3, align: 'right' }],
    d.byCashier.map(r => [r.cashier, r.count, m(r.total)]), 'No sales.');
  section(doc, 'Sales by category');
  table(doc, [{ label: 'Category', w: .5 }, { label: 'Qty', w: .2, align: 'right' }, { label: 'Revenue', w: .3, align: 'right' }],
    d.byCategory.map(r => [r.category, r.qty, m(r.revenue)]), 'No items sold.');
  section(doc, 'Items sold');
  table(doc, [{ label: 'Item', w: .5 }, { label: 'SKU', w: .18 }, { label: 'Qty', w: .12, align: 'right' }, { label: 'Revenue', w: .2, align: 'right' }],
    d.items.map(r => [r.name, r.sku || '', r.qty, m(r.revenue)]), 'No items sold.');
}

function transactionsSection(doc, d, m, withRegister) {
  section(doc, 'Transactions');
  const cols = [{ label: 'Time', w: .16 }, { label: 'Receipt', w: .12 }, ...(withRegister ? [{ label: 'Reg', w: .06 }] : []), { label: 'Cashier', w: .15 },
    { label: 'Customer', w: withRegister ? .17 : .2 }, { label: 'Items', w: .07, align: 'right' }, { label: 'Paid by', w: .1 }, { label: 'Total', w: .1, align: 'right' }, { label: 'Status', w: .07 }];
  table(doc, cols, d.sales.map(s => [new Date(s.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }), s.receipt_no,
    ...(withRegister ? [s.register_id] : []), s.cashier, s.customer_name || 'Walk-in', s.item_count ?? '', s.method, m(s.total),
    s.status === 'completed' ? 'OK' : { v: 'VOID', color: C.red }]), 'No transactions.');
}

function drawerSection(doc, rows) {
  section(doc, 'Cash drawer openings');
  table(doc, [{ label: 'Time', w: .2 }, { label: 'Register', w: .1 }, { label: 'By', w: .2 }, { label: 'Reason', w: .35 }, { label: 'Result', w: .15 }],
    rows.map(l => [new Date(l.created_at).toLocaleTimeString(), l.register_id, l.user_name || '', l.reason,
      l.ok ? 'Opened' : { v: /skipped/.test(l.reason) ? 'Skipped' : 'Failed', color: C.red }]), 'The drawer was not opened.');
}

const fmtVar = (v, m) => (v == null ? 'Not counted' : v === 0 ? 'Balanced' : (v > 0 ? 'Over ' : 'Short ') + m(Math.abs(v)));
const varColor = v => (v == null || v === 0 ? C.green : C.red);

function shiftPdf(res, d, s) {
  const m = n => (s.currency || '$') + Number(n || 0).toFixed(2);
  const sh = d.shift;
  const doc = makePdf(res, `shift-${sh.id}-register-${sh.register_id}-${sh.opened_at.slice(0, 10)}.pdf`);
  const dur = (new Date(sh.closed_at || Date.now()) - new Date(sh.opened_at)) / 60000;
  header(doc, s, 'Shift report', `Register ${sh.register_id}  |  Shift #${sh.id}  |  ${sh.status === 'open' ? 'STILL OPEN (interim report)' : 'Closed'}`);
  kv(doc, [['Opened by', sh.user_name], ['Opened', new Date(sh.opened_at).toLocaleString()], ['Closed', sh.closed_at ? new Date(sh.closed_at).toLocaleString() : 'Open'],
    ['Closed by', sh.closed_by || '—'], ['Duration', `${Math.floor(dur / 60)}h ${Math.round(dur % 60)}m`], ['Register', sh.register_id]]);
  section(doc, 'Cash reconciliation');
  kv(doc, [['Opening float', m(d.cash.opening)], ['+ Cash sales', m(d.cash.cashSales)], ['+ Paid in', m(d.cash.paidIn)],
    ['- Paid out', m(d.cash.paidOut)], ['= Expected in drawer', m(d.cash.expected), C.accent], ['Counted', d.cash.counted == null ? '—' : m(d.cash.counted)],
    ['Over / short', fmtVar(d.cash.variance, m), varColor(d.cash.variance)]]);
  if (sh.open_note || sh.close_note) {
    doc.moveDown(0.3).font('Helvetica').fontSize(9).fillColor(C.muted)
      .text(text([sh.open_note && 'Opening note: ' + sh.open_note, sh.close_note && 'Closing note: ' + sh.close_note].filter(Boolean).join('\n')));
  }
  salesSections(doc, d, m);
  section(doc, 'Cash in / out');
  table(doc, [{ label: 'Time', w: .2 }, { label: 'Type', w: .12 }, { label: 'Reason', w: .38 }, { label: 'By', w: .15 }, { label: 'Amount', w: .15, align: 'right' }],
    d.movements.map(mv => [new Date(mv.created_at).toLocaleTimeString(), mv.type === 'in' ? 'Paid in' : 'Paid out', mv.reason || '', mv.user_name || '', (mv.type === 'in' ? '+' : '-') + m(mv.amount)]),
    'No cash added or removed.');
  transactionsSection(doc, d, m, false);
  drawerSection(doc, d.drawer);
  ensure(doc, 70);
  doc.moveDown(2);
  const y = doc.y, x = doc.page.margins.left;
  doc.moveTo(x, y).lineTo(x + 220, y).moveTo(x + 290, y).lineTo(x + 510, y).lineWidth(0.7).strokeColor(C.ink).stroke();
  doc.font('Helvetica').fontSize(8).fillColor(C.muted).text('Counted by (signature)', x, y + 4).text('Verified by (manager)', x + 290, y + 4);
  footer(doc, s);
  doc.end();
}

function dayPdf(res, d, s, label) {
  const m = n => (s.currency || '$') + Number(n || 0).toFixed(2);
  const doc = makePdf(res, `day-report-${label.replace(/[^\w-]+/g, '_')}.pdf`);
  header(doc, s, 'Daily sales report', label);
  section(doc, 'Shifts');
  table(doc, [{ label: 'Register', w: .08 }, { label: 'Cashier', w: .16 }, { label: 'Opened', w: .14 }, { label: 'Closed', w: .14 }, { label: 'Float', w: .1, align: 'right' },
    { label: 'Expected', w: .12, align: 'right' }, { label: 'Counted', w: .12, align: 'right' }, { label: 'Over/short', w: .14, align: 'right' }],
  d.shifts.map(sh => {
    const t = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Open');
    return [sh.register_id, sh.user_name, t(sh.opened_at), t(sh.closed_at), m(sh.opening_cash), sh.expected_cash == null ? '—' : m(sh.expected_cash),
      sh.counted_cash == null ? '—' : m(sh.counted_cash), { v: fmtVar(sh.variance, m), color: varColor(sh.variance) }];
  }), 'No shifts in this period.');
  salesSections(doc, d, m);
  transactionsSection(doc, d, m, true);
  drawerSection(doc, d.drawer);
  footer(doc, s);
  doc.end();
}

module.exports = { shiftSummary, daySummary, shiftPdf, dayPdf };
