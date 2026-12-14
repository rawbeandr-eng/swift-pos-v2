// One receipt layout used by the print preview and the live preview in Settings.
// Each element follows a show_* setting ('0' hides it), matching the ESC/POS output in server/receipt.js.
const RECEIPT_ELEMENTS = [
  ['show_logo', 'Store logo'], ['show_store_name', 'Store name'], ['show_address', 'Address'], ['show_phone', 'Phone'],
  ['show_header', 'Top message'], ['show_receipt_no', 'Receipt number'], ['show_date', 'Date & time'], ['show_cashier', 'Cashier'],
  ['show_register', 'Register'], ['show_customer', 'Customer name'], ['show_sku', 'Item SKUs'], ['show_unit_price', 'Qty × unit price'],
  ['show_item_count', 'Item count'], ['show_subtotal', 'Subtotal'], ['show_discount', 'Discounts'], ['show_tax', 'Tax line'], ['show_tax_rate', 'Tax rate (%) next to tax name'],
  ['show_tender', 'Payment, tendered & change'], ['show_loyalty', 'Points earned & balance'], ['show_note', 'Order note'],
  ['show_footer', 'Footer / return policy'], ['show_code', 'QR / barcode'],
];

const RECEIPT_CSS = `
  .paper { background: #fff; color: #000; padding: 4mm 3mm; font-family: 'Courier New', ui-monospace, monospace; line-height: 1.35; }
  .paper.w80 { width: 80mm; } .paper.w58 { width: 58mm; }
  .paper .c { text-align: center; } .paper .b { font-weight: 700; }
  .paper .lr { display: flex; justify-content: space-between; gap: 6px; }
  .paper .lr span:last-child { white-space: nowrap; }
  .paper .rule { border-top: 1px dashed #000; margin: 6px 0; }
  .paper .big { font-size: 1.35em; font-weight: 700; }
  .paper .logo { display: block; margin: 0 auto 6px; max-width: 60%; max-height: 90px; filter: grayscale(1) contrast(1.4); }
  .paper .code { display: block; margin: 8px auto 2px; image-rendering: pixelated; }
  .paper .void { text-align: center; font-size: 1.6em; font-weight: 700; border: 2px solid #000; margin: 6px 0; }
  .paper .indent { padding-left: 2ch; } .paper .sku { padding-left: 2ch; font-size: .85em; }
  .paper p { margin: 0; white-space: pre-wrap; }`;

function receiptHtml({ sale, items, customer }, s, width) {
  const on = k => s[k] !== '0';
  const m = n => (s.currency || '$') + Number(n || 0).toFixed(2);
  const lr = (l, r, cls = '') => `<div class="lr ${cls}"><span>${l}</span><span>${r}</span></div>`;
  const meta = [['show_receipt_no', 'Receipt', sale.receipt_no], ['show_date', 'Date', dt(sale.created_at)], ['show_cashier', 'Cashier', sale.cashier],
    ['show_register', 'Register', sale.register_id], ['show_customer', 'Customer', sale.customer_name]].filter(([k, , v]) => on(k) && v);
  const code = s.receipt_code === 'code128' ? 'code128' : 'qrcode';
  const showCode = on('show_code') && s.receipt_code !== 'none';
  return `
    ${on('show_logo') && s.receipt_logo ? `<img class="logo" src="/uploads/${encodeURIComponent(s.receipt_logo)}" alt="">` : ''}
    ${on('show_store_name') ? `<div class="c big">${esc(s.store_name)}</div>` : ''}
    ${on('show_address') ? `<p class="c">${esc(s.store_address)}</p>` : ''}
    ${on('show_phone') && s.store_phone ? `<p class="c">Tel: ${esc(s.store_phone)}</p>` : ''}
    ${on('show_header') && s.receipt_header ? `<p class="c" style="margin-top:6px">${esc(s.receipt_header)}</p>` : ''}
    ${sale.status === 'void' ? '<div class="void">VOID</div>' : ''}
    <div class="rule"></div>
    ${meta.map(([, l, v]) => lr(l, esc(v))).join('')}
    ${meta.length ? '<div class="rule"></div>' : ''}
    ${items.map(i => {
      const nm = esc(i.name) + (i.taxable ? '' : ' (NT)');
      const row = on('show_unit_price') && i.qty !== 1
        ? `<div>${nm}</div>${lr(`${i.qty} × ${m(i.price)}`, m(i.line_total), 'indent')}`
        : lr(i.qty !== 1 ? `${i.qty} × ${nm}` : nm, m(i.line_total));
      return row + (on('show_sku') && i.sku ? `<div class="sku">SKU ${esc(i.sku)}</div>` : '');
    }).join('')}
    <div class="rule"></div>
    ${on('show_item_count') ? lr('Items', items.reduce((a, i) => a + i.qty, 0)) : ''}
    ${on('show_subtotal') ? lr('Subtotal', m(sale.subtotal)) : ''}
    ${on('show_discount') && sale.discount > 0 ? lr('Discount', '-' + m(sale.discount)) : ''}
    ${on('show_tax') ? lr(esc(s.tax_label) + (on('show_tax_rate') ? ` (${esc(s.tax_rate)}%)` : ''), m(sale.tax)) : ''}
    ${lr('TOTAL', m(sale.total), 'big')}
    ${on('show_tender') ? `<div class="rule"></div>${sale.redeem_value > 0 ? lr(`Paid with points (${sale.points_redeemed})`, m(sale.redeem_value)) : ''}
      ${sale.method !== 'loyalty' ? lr('Paid by', esc(sale.method.toUpperCase())) : ''}
      ${sale.method === 'cash' ? lr('Tendered', m(sale.tendered)) + lr('Change', m(sale.change_due), 'b') : sale.redeem_value > 0 && sale.method !== 'loyalty' ? lr('Amount charged', m(sale.total - sale.redeem_value)) : ''}` : ''}
    ${on('show_loyalty') && sale.customer_id ? `<div class="rule"></div>${sale.points_earned ? lr('Points earned', '+' + sale.points_earned) : ''}${customer ? lr('Points balance', customer.points) : ''}` : ''}
    ${on('show_note') && sale.note ? `<div class="rule"></div><p>Note: ${esc(sale.note)}</p>` : ''}
    <div class="rule"></div>
    ${on('show_footer') && s.receipt_footer ? `<p class="c">${esc(s.receipt_footer)}</p>` : ''}
    ${showCode ? `<img class="code" src="/api/barcode?type=${code}&text=${encodeURIComponent(sale.receipt_no)}" alt="Receipt code ${esc(sale.receipt_no)}" style="width:${code === 'code128' ? '85%' : '34%'}">
      ${code === 'qrcode' ? `<p class="c">${esc(sale.receipt_no)}</p>` : ''}` : ''}`;
}

function applyPaper(el, s, width) {
  el.className = 'paper w' + width;
  el.style.fontSize = (Number(s.receipt_font) || 12) * (width === '58' ? 0.85 : 1) + 'px';
}

// Sample data for the Settings preview.
const SAMPLE_RECEIPT = {
  sale: { receipt_no: 'R000123', created_at: new Date().toISOString(), cashier: 'Jamie', register_id: '1', customer_name: 'Jane Smith', customer_id: 1,
    subtotal: 21.46, discount: 2.15, redeem_value: 1, points_redeemed: 100, tax: 1.83, total: 21.14, method: 'cash', tendered: 25, change_due: 4.86,
    points_earned: 20, note: 'Bag for the eggs, please', status: 'completed' },
  items: [{ name: 'Organic Milk 1L', sku: '1001', qty: 2, price: 3.99, line_total: 7.98, taxable: 1 },
    { name: 'Sourdough Bread', sku: '1002', qty: 1, price: 4.5, line_total: 4.5, taxable: 1 },
    { name: 'Avocado', sku: '1003', qty: 3, price: 1.5, line_total: 4.5, taxable: 0 },
    { name: 'Orange Juice 1L', sku: '1007', qty: 1, price: 4.48, line_total: 4.48, taxable: 1 }],
  customer: { name: 'Jane Smith', points: 1260 },
};
