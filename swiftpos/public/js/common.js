// Shared helpers for every page: API client, escaping, money, toasts, form modals, date ranges.
const API = {
  get token() { return localStorage.getItem('sp_token'); },
  get user() { try { return JSON.parse(localStorage.getItem('sp_user')); } catch { return null; } },
  save(token, user) { localStorage.setItem('sp_token', token); localStorage.setItem('sp_user', JSON.stringify(user)); },
  logout() { localStorage.removeItem('sp_token'); localStorage.removeItem('sp_user'); location.href = '/'; },
  can(p) { return !!this.user?.permissions?.includes(p); },
  canAny(list) { return list.some(p => this.can(p)); },
  require(...perms) {
    if (!this.token || !this.user) return this.logout();
    if (perms.length && !this.canAny(perms)) location.href = '/';
  },
  async req(method, url, body) {
    const opt = { method, headers: {} };
    if (this.token) opt.headers.Authorization = 'Bearer ' + this.token;
    if (body instanceof FormData) opt.body = body;
    else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let res;
    try { res = await fetch('/api' + url, opt); } catch { throw new Error("Can't reach the SwiftPOS server. Check that it's running."); }
    if (res.status === 401 && this.token && url !== '/auth/login') { this.logout(); throw new Error('Session expired.'); }
    const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.blob();
    if (!res.ok) throw new Error(data.error || 'Request failed.');
    return data;
  },
  get(u) { return this.req('GET', u); },
  post(u, b) { return this.req('POST', u, b ?? {}); },
  put(u, b) { return this.req('PUT', u, b); },
  del(u) { return this.req('DELETE', u); },
};
const ADMIN_PERMS = ['products', 'sales', 'customers', 'reports', 'users', 'timeclock', 'media', 'settings'];

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
window.CUR = '$';
const money = n => (Number(n) < 0 ? '-' : '') + window.CUR + Math.abs(Number(n) || 0).toFixed(2);
const dt = iso => iso ? new Date(iso).toLocaleString() : '—';
const hm = mins => `${Math.floor(mins / 60)}h ${Math.round(mins % 60)}m`;

function toast(msg, type = 'i') {
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg; t.className = 'show ' + type;
  clearTimeout(t._h); t._h = setTimeout(() => { t.className = ''; }, 2800);
}
// Run an async action and show its error as a toast.
async function attempt(fn, ok) {
  try { const v = await fn(); if (ok) toast(ok, 's'); return v; } catch (e) { toast(e.message, 'e'); }
}

function fieldHtml(f, v) {
  v = v ?? f.value ?? '';
  const lab = `<span>${esc(f.label)}</span>`;
  if (f.type === 'select') {
    return `<label class="field">${lab}<select name="${f.k}" class="inp">${f.options.map(o => {
      const [val, text] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(text)}</option>`;
    }).join('')}</select></label>`;
  }
  if (f.type === 'checkbox') return `<label class="check"><input type="checkbox" name="${f.k}" ${v && v !== '0' ? 'checked' : ''}> ${esc(f.label)}</label>`;
  if (f.type === 'checks') {
    return `<fieldset class="field">${lab}${f.options.map(o => `<label class="check"><input type="checkbox" name="${f.k}" value="${esc(o)}" ${(v || []).includes(o) ? 'checked' : ''}> ${esc(o)}</label>`).join('')}</fieldset>`;
  }
  if (f.type === 'textarea') return `<label class="field">${lab}<textarea name="${f.k}" class="inp">${esc(v)}</textarea></label>`;
  if (f.type === 'image') {
    return `<div class="field"><span>${esc(f.label)}</span><div class="row">
      <img data-prev="${f.k}" src="${v ? '/uploads/' + encodeURIComponent(v) : ''}" alt="" class="img-prev" ${v ? '' : 'hidden'}>
      <input type="file" name="${f.k}" accept="image/png,image/jpeg,image/webp,image/gif" class="inp grow"></div>
      ${v ? `<label class="check"><input type="checkbox" name="${f.k}__remove"> Remove current image</label>` : ''}</div>`;
  }
  if (f.type === 'note') return `<p class="muted" style="margin-bottom:12px">${f.html}</p>`;
  const attrs = ['required', 'step', 'min', 'max', 'placeholder', 'pattern', 'inputmode', 'autocomplete', 'list'].filter(a => f[a] !== undefined)
    .map(a => f[a] === true ? a : `${a}="${esc(f[a])}"`).join(' ');
  return `<label class="field">${lab}<input name="${f.k}" class="inp" type="${f.type || 'text'}" value="${esc(v)}" ${attrs}></label>`;
}

// Generic modal form. Resolves with an object of values, or null when cancelled.
function formModal(title, fields, values = {}, submit = 'Save', extraClass = '') {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'overlay';
    wrap.innerHTML = `<form class="modal ${extraClass}" role="dialog" aria-modal="true"><h2>${esc(title)}</h2>
      ${fields.map(f => fieldHtml(f, values[f.k])).join('')}
      <div class="modal-foot"><button type="button" class="btn ghost" data-x>Cancel</button><button class="btn primary">${esc(submit)}</button></div></form>`;
    document.body.append(wrap);
    const form = wrap.querySelector('form');
    const close = v => { wrap.remove(); resolve(v); };
    (form.querySelector('input:not([type=checkbox]):not([type=file]),select,textarea') || form.querySelector('.btn.primary')).focus();
    form.querySelectorAll('input[type=file]').forEach(inp => {
      inp.onchange = () => { const img = form.querySelector(`[data-prev="${inp.name}"]`); if (img && inp.files[0]) { img.src = URL.createObjectURL(inp.files[0]); img.hidden = false; } };
    });
    wrap.querySelector('[data-x]').onclick = () => close(null);
    wrap.addEventListener('keydown', e => { if (e.key === 'Escape') close(null); });
    form.onsubmit = e => {
      e.preventDefault();
      const out = {};
      fields.forEach(f => {
        if (f.type === 'note') return;
        if (f.type === 'checkbox') out[f.k] = form.elements[f.k].checked;
        else if (f.type === 'image') { out[f.k] = form.elements[f.k].files[0] || null; out[f.k + '__remove'] = !!form.elements[f.k + '__remove']?.checked; }
        else if (f.type === 'checks') out[f.k] = [...form.querySelectorAll(`[name="${f.k}"]:checked`)].map(c => c.value);
        else out[f.k] = form.elements[f.k].value;
      });
      close(out);
    };
  });
}
// Free-form modal. Returns { el, close }. Elements with [data-close] close it.
function showModal(html, cls = '') {
  const wrap = document.createElement('div');
  wrap.className = 'overlay';
  wrap.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  document.body.append(wrap);
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape' && document.body.lastElementChild === wrap) close(); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  return { el: wrap.querySelector('.modal'), close };
}
const thumb = (p, size = 36) => p.image
  ? `<img src="/uploads/${encodeURIComponent(p.image)}" alt="" style="width:${size}px;height:${size}px;object-fit:cover;border-radius:6px;vertical-align:middle">`
  : `<span aria-hidden="true" style="font-size:${Math.round(size * .6)}px">${esc(p.emoji || '📦')}</span>`;
const confirmBox = (title, detail = '', label = 'Confirm') =>
  formModal(title, detail ? [{ type: 'note', html: esc(detail) }] : [], {}, label).then(v => !!v);

// Date ranges in the user's local timezone, sent to the server as ISO strings.
function rangeFor(kind, fromStr, toStr) {
  if (kind === 'all') return `from=1970-01-01T00:00:00.000Z&to=${new Date(Date.now() + 864e5).toISOString()}`;
  const d = new Date(); d.setHours(0, 0, 0, 0);
  const start = new Date(d);
  if (kind === 'week') start.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (kind === 'month') start.setDate(1);
  if (kind === '30') start.setDate(d.getDate() - 29);
  let end = new Date(d); end.setDate(d.getDate() + 1);
  if (kind === 'custom' && fromStr && toStr) {
    const f = new Date(fromStr + 'T00:00'), t = new Date(toStr + 'T00:00'); t.setDate(t.getDate() + 1);
    return `from=${f.toISOString()}&to=${t.toISOString()}`;
  }
  return `from=${start.toISOString()}&to=${end.toISOString()}`;
}
const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const fromLocalInput = v => (v ? new Date(v).toISOString() : '');

function downloadCsv(name, rows) {
  const csv = rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: name });
  a.click(); URL.revokeObjectURL(a.href);
}
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

// Date-range picker used by reports, transactions and payroll.
const rangeCtl = (id, def = 'today') => `
  <select class="inp" id="${id}" style="width:auto">${[['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['30', 'Last 30 days'], ['all', 'All time'], ['custom', 'Custom dates']]
    .map(([v, l]) => `<option value="${v}" ${v === def ? 'selected' : ''}>${l}</option>`).join('')}</select>
  <input type="date" class="inp" id="${id}-f" hidden style="width:auto" aria-label="From"><input type="date" class="inp" id="${id}-t" hidden style="width:auto" aria-label="To">`;
const rangeQS = id => rangeFor($(id).value, $(id + '-f').value, $(id + '-t').value);
function wireRange(id, cb) {
  $(id).onchange = () => { const c = $(id).value === 'custom'; $(id + '-f').hidden = $(id + '-t').hidden = !c; if (!c) attempt(cb); };
  $(id + '-f').onchange = $(id + '-t').onchange = () => { if ($(id + '-f').value && $(id + '-t').value) attempt(cb); };
}

// Download a file from the API (PDFs, backups) with the sign-in token attached.
async function downloadFile(apiPath, filename) {
  const blob = await API.get(apiPath);
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
// Query-string range covering the whole local calendar day of an ISO timestamp.
function dayRange(iso) {
  const d = new Date(iso); d.setHours(0, 0, 0, 0);
  const e = new Date(d); e.setDate(d.getDate() + 1);
  return `from=${d.toISOString()}&to=${e.toISOString()}&label=${encodeURIComponent(d.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }))}`;
}
