/*
 * Hisaab web app. The same tables as the phone (built from the schema the phone sends) live in an
 * in-browser SQLite (sql.js), kept in IndexedDB, and stay in step with the cloud copy (Supabase,
 * table hisaab_rows) the way the phone does: pull what changed since last time, then send what
 * changed here. New rows made here get negative ids, so they never clash with the phone's.
 *
 * The reports, khata and balances use the phone app's own SQL (data/Repo.kt), so the numbers match.
 */
'use strict';

// ------------------------------------------------------------------ small helpers

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtINR = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });
function money(paise, sign = false) {
  const p = Number(paise || 0);
  const s = '₹' + fmtINR.format(Math.abs(p) / 100);
  return (p < 0 ? '−' : sign && p > 0 ? '+' : '') + s;
}
/** "1,250.50", "100+50" → paise (null if it can't be read). */
function parseAmount(text) {
  const t = String(text || '').replace(/[₹,\s]/g, '');
  if (!t) return null;
  if (!/^[0-9+\-*/.()]+$/.test(t)) return null;
  try {
    const v = Function('"use strict"; return (' + t + ')')();
    if (!isFinite(v) || v <= 0) return null;
    return Math.round(v * 100);
  } catch (e) { return null; }
}
const DAY = 86400000;
function monthRange(ym) { // "2026-11" → [start, end) local
  const [y, m] = ym.split('-').map(Number);
  return [new Date(y, m - 1, 1).getTime(), new Date(y, m, 1).getTime()];
}
function thisMonth() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
function monthLabel(ym) { const [y, m] = ym.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' }); }
function shiftMonth(ym, n) { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
const dayLabel = (ms) => new Date(ms).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const timeLabel = (ms) => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function localInput(ms) { const d = new Date(ms); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }
/** A category / emoji icon as text (for drop-downs): pictures don't fit there. */
function icon(i, fallback = '•') { return !i || String(i).startsWith('asset:') || String(i).startsWith('file:') ? fallback : i; }
/** The same as HTML: bundled pictures ("asset:type_lending") show as images. */
function iconHtml(i, fallback = '•') {
  if (i && String(i).startsWith('asset:')) return `<img class="ic-img" src="icons/${esc(String(i).slice(6))}.png" alt="">`;
  return icon(i, fallback);
}

// ------------------------------------------------------------------ account badges (as on the phone)

const INSTITUTIONS = [
  ["SBI","SBI","#2D5FAA",["sbi", "state bank"],false],
  ["HDFC","HDFC","#004C8F",["hdfc"],false],
  ["ICICI","ICICI","#B02A30",["icici"],false],
  ["AXIS","AXIS","#97144D",["axis"],false],
  ["KOTAK","KOTAK","#ED1C24",["kotak", "811"],false],
  ["IDFC","IDFC","#9C1D26",["idfc"],false],
  ["INDUS","INDUS","#8B1E3F",["indusind", "indus", "indie"],false],
  ["YES","YES","#00518F",["yes bank", "yes pop", "yes"],false],
  ["PNB","PNB","#A6192E",["pnb", "punjab national"],false],
  ["BOB","BOB","#F15A29",["bob", "baroda"],false],
  ["CANARA","CANARA","#0072BC",["canara"],false],
  ["UNION","UNION","#E31E24",["union bank"],false],
  ["CBI","CBI","#1F4E9C",["central bank"],false],
  ["AU","AU","#6D2077",["au bank", "au small", "au "],false],
  ["FEDERAL","FED","#0B4EA2",["federal"],false],
  ["RBL","RBL","#21409A",["rbl"],false],
  ["SCAPIA","SCAPIA","#5B3FD6",["scapia"],false],
  ["ONECARD","ONE","#222222",["onecard", "one card"],false],
  ["HSBC","HSBC","#DB0011",["hsbc"],false],
  ["SCB","SC","#0473EA",["standard chartered", "stanchart", "scb"],false],
  ["AMEX","AMEX","#2E77BC",["amex", "american express"],false],
  ["PAYTM","PAYTM","#00BAF2",["paytm"],false],
  ["PHONEPE","PE","#5F259F",["phonepe"],false],
  ["GPAY","GPAY","#1A73E8",["gpay", "google pay"],false],
  ["AMAZON","AMZN","#FF9900",["amazon"],true],
  ["CRED","CRED","#1B1B1B",["cred"],false],
  ["GROWW","GROWW","#00B386",["groww"],false],
  ["ZERODHA","ZRD","#387ED1",["zerodha", "kite"],false],
  ["UPSTOX","UPSTX","#5A2D82",["upstox"],false],
  ["LIC","LIC","#FFD500",["lic"],true],
  ["EPF","EPF","#3F51B5",["epf", "pf ", "provident"],false],
  ["PPF","PPF","#2E7D32",["ppf"],false],
  ["NPS","NPS","#6A1B9A",["nps"],false],
  ["PLUXEE","PLX","#00A651",["pluxee", "sodexo"],false],
  ["POST","POST","#C62828",["post office", "ippb", "india post"],false],
  ["CITI","CITI","#056DAE",["citi", "citibank"],false],
  ["DBS","DBS","#E4002B",["dbs", "digibank"],false],
  ["BANDHAN","BNDN","#E5302F",["bandhan"],false],
  ["BAJAJ","BAJAJ","#005BAC",["bajaj"],false],
  ["BOI","BOI","#F37021",["boi", "bank of india"],false],
  ["FINO","FINO","#E0312E",["fino"],false],
  ["AIRTEL","AIRTL","#E40000",["airtel"],false],
].map(([code, short, color, keys, dark]) => ({ code, short, color, keys, dark }));
const BANK_ICON = { SBI: 'bank_sbi', HDFC: 'bank_hdfc', ICICI: 'bank_icici', AXIS: 'bank_axis', KOTAK: 'bank_kotak', IDFC: 'bank_idfc',
  INDUS: 'bank_indus', YES: 'bank_yes', PNB: 'bank_pnb', BOB: 'bank_bob', CANARA: 'bank_canara', UNION: 'bank_union', CBI: 'bank_cbi',
  AU: 'bank_au', FEDERAL: 'bank_federal', RBL: 'bank_rbl', HSBC: 'bank_hsbc', SCB: 'bank_scb', AMEX: 'bank_amex', PAYTM: 'bank_paytm',
  GPAY: 'bank_gpay', AMAZON: 'bank_amazon', LIC: 'bank_lic', CITI: 'bank_citi', DBS: 'bank_dbs', BANDHAN: 'bank_bandhan',
  BAJAJ: 'bank_bajaj', BOI: 'bank_boi', FINO: 'bank_fino', AIRTEL: 'bank_airtel' };
const TYPE_EMOJI = { BANK: '🏦', CASH: '💵', CREDIT_CARD: '💳', LOAN: '📉', WALLET: '👛', INVESTMENT: '📈' };
const instCache = new Map();
/** The bank an account name points to ("Axis 4586" → Axis): whole words, longest key wins. */
function detectInstitution(name) {
  if (instCache.has(name)) return instCache.get(name);
  const low = ' ' + String(name || '').toLowerCase() + ' ';
  let best = null, bestLen = 0;
  for (const it of INSTITUTIONS) for (const k0 of it.keys) {
    const k = k0.trim();
    if (k.length <= bestLen) continue;
    const re = new RegExp('(^|[^a-z0-9])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])');
    if (re.test(low)) { best = it; bestLen = k.length; }
  }
  instCache.set(name, best);
  return best;
}
function institutionOf(code, name) {
  if (code === '-') return null;
  if (code) return INSTITUTIONS.find((i) => i.code === code) || detectInstitution(name);
  return detectInstitution(name);
}
/** An account's small badge: its bank's logo, else the bank's short code on its colour, else the type's emoji. */
function acctBadge(name, inst, bankIcon, type) {
  if (name == null) return '';
  const it = institutionOf(inst || '', name);
  const set = bankIcon || '';
  const asset = set === 'none' ? null : set.startsWith('asset:') ? set.slice(6) : !set ? (it && BANK_ICON[it.code]) : null;
  if (asset) return `<img class="acc-ic" src="icons/${esc(asset)}.png" alt="">`;
  if (it) return `<span class="acc-badge" style="background:${it.color};color:${it.dark ? '#1b1b1b' : '#fff'}">${esc(it.short)}</span>`;
  return `<span class="acc-emoji">${TYPE_EMOJI[type] || '📁'}</span>`;
}
/** "[logo] SBI" for a list line. */
const acctLabel = (name, inst, bankIcon, type) => `<span class="acc">${acctBadge(name, inst, bankIcon, type)}${esc(name || '?')}</span>`;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), 2600); }
/** A new id for a row made here: negative, so it never meets the phone's (positive) ids. */
let lastId = 0;
function newId() { let id = -(Date.now() * 1000 + Math.floor(Math.random() * 1000)); if (id >= lastId) id = lastId - 1; lastId = id; return id; }

// ------------------------------------------------------------------ settings and the cloud

/**
 * Your own Supabase project, built in so a new device only asks for email and password. The anon key
 * is meant to be public (it's in every page that uses Supabase): row-level security keeps each
 * account's rows to itself, and new sign-ups are off in the project.
 */
const DEFAULT_CFG = {
  url: 'https://nqpkxwgwuiqqsbljkhko.supabase.co',
  key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5xcGt4d2d3dWlxcXNibGpraGtvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYyMjM2NTEsImV4cCI6MjExMTc5OTY1MX0.DOktOQWOy4qLv75YAsNFU675SAI5FiDUGihkGQi5qZ0',
};

const store = {
  get cfg() { try { return JSON.parse(localStorage.getItem('hisaab.cfg')) || DEFAULT_CFG; } catch (e) { return DEFAULT_CFG; } },
  set cfg(v) { localStorage.setItem('hisaab.cfg', JSON.stringify(v)); },
  get session() { try { return JSON.parse(localStorage.getItem('hisaab.session')) || null; } catch (e) { return null; } },
  set session(v) { if (v) localStorage.setItem('hisaab.session', JSON.stringify(v)); else localStorage.removeItem('hisaab.session'); },
  get device() {
    let d = localStorage.getItem('hisaab.device');
    if (!d) { d = 'web-' + Math.random().toString(36).slice(2, 10); localStorage.setItem('hisaab.device', d); }
    return d;
  },
};

class CloudError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

async function api(method, path, body, token, extra = {}) {
  const cfg = store.cfg;
  const r = await fetch(cfg.url.replace(/\/+$/, '') + path, {
    method,
    headers: { apikey: cfg.key, ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json', ...extra },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) {
    let m = text;
    try { const o = JSON.parse(text); m = o.error_description || o.msg || o.message || text; } catch (e) { /* plain text */ }
    throw new CloudError(r.status, m || ('Server said ' + r.status));
  }
  return text ? JSON.parse(text) : null;
}

function keepSession(o) {
  if (!o.access_token) throw new CloudError(0, 'Confirm the account from your mail first.');
  store.session = { access: o.access_token, refresh: o.refresh_token, user: o.user.id, email: o.user.email, expires: Date.now() + (o.expires_in || 3600) * 1000 };
}
async function signIn(email, password) { keepSession(await api('POST', '/auth/v1/token?grant_type=password', { email, password })); }
async function token() {
  const s = store.session;
  if (!s) throw new CloudError(401, 'Not signed in');
  if (s.expires > Date.now() + 60000) return s.access;
  keepSession(await api('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh }));
  return store.session.access;
}

// ------------------------------------------------------------------ the local database

let SQL = null;
let db = null;
const IDB = 'hisaab';

function idb() {
  return new Promise((ok, bad) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}
async function idbGet(k) { const d = await idb(); return new Promise((ok, bad) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); }); }
async function idbSet(k, v) { const d = await idb(); return new Promise((ok, bad) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = () => bad(t.error); }); }
async function idbDel(k) { const d = await idb(); return new Promise((ok) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = () => ok(); }); }

const dbKey = () => 'db:' + store.session.user;
const metaKey = () => 'meta:' + store.session.user;
let meta = { seq: 0, schema: null };
let saveTimer = null;
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); }
async function saveNow() { if (!db) return; await idbSet(dbKey(), db.export()); await idbSet(metaKey(), meta); }

function q(sql, params = []) {
  const st = db.prepare(sql);
  try {
    st.bind(params);
    const out = [];
    while (st.step()) out.push(st.getAsObject());
    return out;
  } finally { st.free(); }
}
const one = (sql, params) => q(sql, params)[0] || null;
const val = (sql, params) => { const r = one(sql, params); return r ? Object.values(r)[0] : null; };
function run(sql, params = []) { db.run(sql, params); }
function hasTable(t) { return !!one("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?", [t]); }

// ------------------------------------------------------------------ sync (same steps as the phone)

const TABLES = ['accounts', 'categories', 'txns', 'budgets', 'planned', 'rules', 'sms_log', 'filters', 'labels', 'txn_labels',
  'vehicles', 'fuel_logs', 'payee_rules', 'bills', 'refund_parts', 'txn_groups', 'payee_names', 'people', 'txn_shares', 'person_groups', 'txn_items'];
const pkCache = {};
function pkOf(t) {
  if (pkCache[t]) return pkCache[t];
  const cols = q(`PRAGMA table_info(${t})`).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  return (pkCache[t] = cols);
}
const colCache = {};
function colsOf(t) { return colCache[t] || (colCache[t] = new Set(q(`PRAGMA table_info(${t})`).map((c) => c.name))); }
const keyExpr = (pk, row) => pk.length === 1 ? `CAST(${row}.${pk[0]} AS TEXT)` : pk.map((c) => `${row}.${c}`).join(" || ':' || ");

function buildDb(schema) {
  db = new SQL.Database();
  for (const [name, sql] of Object.entries(schema.tables)) if (TABLES.includes(name)) db.run(sql);
  for (const sql of schema.indexes || []) { try { db.run(sql); } catch (e) { /* an index the phone made for itself */ } }
  installTriggers();
  for (const k in pkCache) delete pkCache[k];
  for (const k in colCache) delete colCache[k];
}
function installTriggers() {
  db.run('CREATE TABLE IF NOT EXISTS sync_out(seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, k TEXT NOT NULL, UNIQUE(tbl, k))');
  db.run('CREATE TABLE IF NOT EXISTS sync_mute(x INTEGER)');
  db.run('DELETE FROM sync_mute');
  for (const t of TABLES) {
    if (!hasTable(t)) continue;
    const pk = pkOf(t);
    if (!pk.length) continue;
    const w = 'WHEN NOT EXISTS (SELECT 1 FROM sync_mute)';
    const note = (row) => `INSERT OR REPLACE INTO sync_out(tbl, k) VALUES ('${t}', ${keyExpr(pk, row)});`;
    db.run(`CREATE TRIGGER IF NOT EXISTS sync_i_${t} AFTER INSERT ON ${t} ${w} BEGIN ${note('NEW')} END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS sync_u_${t} AFTER UPDATE ON ${t} ${w} BEGIN ${note('OLD')} ${note('NEW')} END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS sync_d_${t} AFTER DELETE ON ${t} ${w} BEGIN ${note('OLD')} END`);
  }
}

function applyRow(t, k, data) {
  const pk = pkOf(t);
  const vals = k.split(':');
  if (!pk.length || vals.length !== pk.length) return;
  if (!data) { run(`DELETE FROM ${t} WHERE ` + pk.map((c) => c + ' = ?').join(' AND '), vals); return; }
  const cols = colsOf(t);
  const names = Object.keys(data).filter((n) => cols.has(n));
  if (!names.length) return;
  run(`INSERT OR REPLACE INTO ${t} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`,
    names.map((n) => { const v = data[n]; return typeof v === 'boolean' ? (v ? 1 : 0) : v; }));
}

let syncing = null;
let syncAgain = false;
function syncState(text) { $('#syncState').textContent = text; }

async function sync() {
  if (syncing) { syncAgain = true; return syncing; }
  syncing = (async () => {
    try {
      syncState('Syncing…');
      let tok = await token();
      // A new shape of the tables from the phone (an app update): build the copy again from the cloud.
      const m = await api('GET', '/rest/v1/hisaab_rows?select=data,seq&tbl=eq.__meta&k=eq.schema', null, tok);
      if (!m.length) throw new CloudError(0, 'Nothing in the cloud yet: sign in on the phone first (More › Cloud sync & web app), let it sync, then reload.');
      const schema = m[0].data;
      const pending = db ? val('SELECT COUNT(*) AS n FROM sync_out') : 0;
      if (!db || !meta.schema || (meta.schema.version !== schema.version && !pending)) {
        buildDb(schema);
        meta = { seq: 0, schema };
      }
      // pull
      let pulled = 0;
      for (;;) {
        const rows = await api('GET', `/rest/v1/hisaab_rows?select=tbl,k,data,deleted,seq,device&seq=gt.${meta.seq}&order=seq.asc&limit=1000`, null, tok);
        if (!rows.length) break;
        db.run('BEGIN');
        try {
          db.run('INSERT INTO sync_mute(x) VALUES (1)');
          for (const r of rows) {
            meta.seq = Math.max(meta.seq, r.seq);
            if (!TABLES.includes(r.tbl) || r.device === store.device || !hasTable(r.tbl)) continue;
            if (one('SELECT 1 AS x FROM sync_out WHERE tbl = ? AND k = ?', [r.tbl, r.k])) continue;
            applyRow(r.tbl, r.k, r.deleted ? null : r.data);
            pulled++;
          }
          db.run('DELETE FROM sync_mute');
          db.run('COMMIT');
        } catch (e) { db.run('ROLLBACK'); throw e; }
        if (rows.length < 1000) break;
      }
      // push
      let pushed = 0;
      for (;;) {
        const batch = q('SELECT seq, tbl, k FROM sync_out ORDER BY seq LIMIT 400');
        if (!batch.length) break;
        const out = batch.map((b) => {
          const pk = pkOf(b.tbl);
          const vals = b.k.split(':');
          const row = hasTable(b.tbl) && pk.length === vals.length ? one(`SELECT * FROM ${b.tbl} WHERE ` + pk.map((c) => c + ' = ?').join(' AND '), vals) : null;
          return { user_id: store.session.user, tbl: b.tbl, k: b.k, device: store.device, deleted: !row, data: row };
        });
        tok = await token();
        await api('POST', '/rest/v1/hisaab_rows?on_conflict=user_id,tbl,k', out, tok, { Prefer: 'resolution=merge-duplicates,return=minimal' });
        run(`DELETE FROM sync_out WHERE seq IN (${batch.map((b) => b.seq).join(',')})`);
        pushed += batch.length;
      }
      await saveNow();
      syncState('Synced ' + new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }));
      if (pulled) render();
      return { pulled, pushed };
    } catch (e) {
      if (e instanceof CloudError && (e.code === 400 || e.code === 401) && /refresh|token|jwt/i.test(e.message)) { logout(); return; }
      syncState('⚠️ ' + e.message);
      throw e;
    } finally {
      syncing = null;
      if (syncAgain) { syncAgain = false; setTimeout(sync, 100); }
    }
  })();
  return syncing;
}
let pushTimer = null;
/** After a change here: keep it, show it, send it in a moment. */
function changed() {
  saveSoon();
  updateInboxCount();
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => sync().catch(() => {}), 1500);
}

// ------------------------------------------------------------------ the phone app's SQL (Repo.kt)

const SIGNED = "CASE WHEN t.type IN ('INCOME','REFUND') THEN t.amount ELSE -t.amount END";
const AFTER_ANCHOR = '(a.anchor_time IS NULL OR t.time > a.anchor_time)';
const NO_STATS = '(SELECT id FROM accounts WHERE no_stats = 1)';
const KHATA_CATS = '(SELECT id FROM categories WHERE khata = 1 OR parent_id IN (SELECT id FROM categories WHERE khata = 1))';
const EFFECTIVE_CAT = 'COALESCE(o.category_id, t.category_id)';
const WHOLE = 'NOT EXISTS (SELECT 1 FROM refund_parts q WHERE q.refund_id = r.id)';
const sharesOf = (e) => `(SELECT COALESCE(SUM(sh.amount), 0) FROM txn_shares sh WHERE sh.txn_id = ${e})`;
const SHARES_HERE = '(SELECT COALESCE(SUM(sh.amount), 0) FROM txn_shares sh WHERE sh.txn_id = txns.id)';
const ALLOC = `(SELECT r.id AS rid, r.refund_of AS eid, r.amount AS amt FROM txns r WHERE r.type = 'REFUND' AND r.refund_of IS NOT NULL AND ${WHOLE}
  UNION ALL SELECT p.refund_id AS rid, p.expense_id AS eid, p.amount AS amt FROM refund_parts p JOIN txns x ON x.id = p.refund_id
  WHERE x.type = 'REFUND' AND x.refund_of IS NOT NULL)`;
const unlinkedAmt = (a) => `(CASE WHEN ${a}.refund_of IS NULL THEN ${a}.amount ELSE ${a}.amount - COALESCE((SELECT SUM(q.amount) FROM refund_parts q WHERE q.refund_id = ${a}.id), ${a}.amount) END)`;
const mineOf = (a, t, o) => `(CASE WHEN EXISTS (SELECT 1 FROM txn_shares s WHERE s.txn_id = ${t}.id) ` +
  `THEN ${a}.amt - (${a}.amt * ${sharesOf(t + '.id')}) / MAX(${t}.amount, 1) ` +
  `ELSE ${a}.amt - (${a}.amt * ${sharesOf(o + '.id')}) / MAX(${o}.amount, 1) END)`;
const mineUnlinked = (u) => `(${unlinkedAmt(u)} - (${unlinkedAmt(u)} * ${sharesOf(u + '.id')}) / MAX(${u}.amount, 1))`;
const UNLINKED_REFUNDS_CAT = -2;
const withSubs = (id) => `(SELECT id FROM categories WHERE id = ${Number(id)} OR parent_id = ${Number(id)})`;

function totals([start, end]) {
  const args = [start, end];
  const inc = val(`SELECT COALESCE(SUM(amount - ${SHARES_HERE}), 0) AS v FROM txns WHERE type = 'INCOME' AND confirmed = 1 AND time >= ? AND time < ? AND account_id NOT IN ${NO_STATS} AND COALESCE(category_id, 0) NOT IN ${KHATA_CATS}`, args);
  const exp = val(`SELECT COALESCE(SUM(amount - ${SHARES_HERE}), 0) AS v FROM txns WHERE type = 'EXPENSE' AND confirmed = 1 AND time >= ? AND time < ? AND account_id NOT IN ${NO_STATS} AND COALESCE(category_id, 0) NOT IN ${KHATA_CATS}`, args);
  const unlinked = val(`SELECT COALESCE(SUM(${mineUnlinked('u')}), 0) AS v FROM txns u WHERE u.type = 'REFUND' AND u.confirmed = 1 AND u.time >= ? AND u.time < ? AND u.account_id NOT IN ${NO_STATS} AND COALESCE(u.category_id, 0) NOT IN ${KHATA_CATS}`, args);
  const refunds = val(`SELECT COALESCE(SUM(${mineOf('a', 't', 'o')}), 0) AS v FROM ${ALLOC} a JOIN txns t ON t.id = a.rid JOIN txns o ON o.id = a.eid
    WHERE t.confirmed = 1 AND o.confirmed = 1 AND COALESCE(o.category_id, 0) NOT IN ${KHATA_CATS}
    AND o.time >= ? AND o.time < ? AND t.account_id NOT IN ${NO_STATS}`, args);
  return { income: inc + unlinked, expense: exp - refunds };
}

function categoryTotals([start, end], type, parentId = null) {
  const range = [start, end];
  let inner, args;
  if (type === 'INCOME') {
    inner = `SELECT category_id AS cid, amount - ${SHARES_HERE} AS amt FROM txns WHERE type = 'INCOME' AND confirmed = 1 AND time >= ? AND time < ? AND account_id NOT IN ${NO_STATS}
      AND COALESCE(category_id, 0) NOT IN ${KHATA_CATS}
      UNION ALL
      SELECT ${UNLINKED_REFUNDS_CAT} AS cid, ${mineUnlinked('u')} AS amt FROM txns u WHERE u.type = 'REFUND' AND u.confirmed = 1
      AND u.time >= ? AND u.time < ? AND u.account_id NOT IN ${NO_STATS} AND ${mineUnlinked('u')} > 0
      AND COALESCE(u.category_id, 0) NOT IN ${KHATA_CATS}`;
    args = [...range, ...range];
  } else {
    inner = `SELECT category_id AS cid, amount - ${SHARES_HERE} AS amt FROM txns WHERE type = 'EXPENSE' AND confirmed = 1 AND time >= ? AND time < ?
      AND account_id NOT IN ${NO_STATS} AND COALESCE(category_id, 0) NOT IN ${KHATA_CATS}
      UNION ALL
      SELECT ${EFFECTIVE_CAT} AS cid, -${mineOf('a', 't', 'o')} AS amt FROM ${ALLOC} a JOIN txns t ON t.id = a.rid JOIN txns o ON o.id = a.eid
      WHERE t.confirmed = 1 AND o.confirmed = 1 AND COALESCE(o.category_id, 0) NOT IN ${KHATA_CATS}
      AND o.time >= ? AND o.time < ? AND t.account_id NOT IN ${NO_STATS}`;
    args = [...range, ...range];
  }
  const keyCol = parentId == null ? 'COALESCE(c0.parent_id, x.cid)' : 'x.cid';
  const drill = parentId == null ? '' : ` WHERE x.cid = ${Number(parentId)} OR c0.parent_id = ${Number(parentId)}`;
  return q(`SELECT y.k AS cid, c.name AS cname, c.icon AS cicon, SUM(y.amt) AS total FROM (
      SELECT ${keyCol} AS k, x.amt AS amt FROM (${inner}) x LEFT JOIN categories c0 ON c0.id = x.cid${drill}
    ) y LEFT JOIN categories c ON c.id = y.k GROUP BY y.k ORDER BY total DESC`, args)
    .map((r) => r.cid === UNLINKED_REFUNDS_CAT ? { ...r, cname: 'Refunds & cashback (not linked)', cicon: '↩️' } : { ...r, cname: r.cname || 'Uncategorised', cicon: iconHtml(r.cicon, r.cname ? esc(r.cname[0].toUpperCase()) : '❔') });
}

function accountsWithBalance(includeArchived = false) {
  return q(`SELECT a.*, a.opening
      + COALESCE((SELECT SUM(${SIGNED}) FROM txns t WHERE t.account_id = a.id AND t.confirmed = 1 AND ${AFTER_ANCHOR}), 0)
      + COALESCE((SELECT SUM(t.amount) FROM txns t WHERE t.type = 'TRANSFER' AND t.to_account_id = a.id AND t.confirmed = 1 AND ${AFTER_ANCHOR}), 0) AS balance,
      COALESCE((SELECT SUM(${SIGNED}) FROM txns t WHERE t.account_id = a.id AND t.confirmed = 0 AND ${AFTER_ANCHOR}), 0)
      + COALESCE((SELECT SUM(t.amount) FROM txns t WHERE t.type = 'TRANSFER' AND t.to_account_id = a.id AND t.confirmed = 0 AND ${AFTER_ANCHOR}), 0) AS waiting
    FROM accounts a ${includeArchived ? '' : 'WHERE a.archived = 0'} ORDER BY a.archived, a.sort, a.name COLLATE NOCASE`);
}

const khataRefunds = (pid) => `((SELECT COALESCE(SUM(a.amt), 0) FROM ${ALLOC} a JOIN txns r ON r.id = a.rid JOIN txns e ON e.id = a.eid ` +
  `WHERE r.confirmed = 1 AND e.confirmed = 1 AND e.type = 'EXPENSE' AND e.person_id = ${pid})` +
  ` + (SELECT COALESCE(SUM(sh.amount), 0) FROM txn_shares sh JOIN txns r ON r.id = sh.txn_id WHERE sh.person_id = ${pid} AND r.confirmed = 1 AND r.type = 'REFUND')` +
  ` + (SELECT COALESCE(SUM((a.amt * es.amount) / MAX(e.amount, 1)), 0) FROM ${ALLOC} a JOIN txns r ON r.id = a.rid ` +
  `JOIN txns e ON e.id = a.eid JOIN txn_shares es ON es.txn_id = e.id AND es.person_id = ${pid} ` +
  `WHERE r.confirmed = 1 AND e.confirmed = 1 AND e.type = 'EXPENSE' AND NOT EXISTS (SELECT 1 FROM txn_shares s WHERE s.txn_id = r.id)))`;
const khataIn = (pid) => `((SELECT COALESCE(SUM(CASE WHEN t.type = 'INCOME' THEN t.amount ELSE ${unlinkedAmt('t')} END), 0) FROM txns t ` +
  `WHERE t.person_id = ${pid} AND t.confirmed = 1 AND t.type IN ('INCOME','REFUND'))` +
  ` + (SELECT COALESCE(SUM(sh.amount), 0) FROM txn_shares sh JOIN txns t ON t.id = sh.txn_id WHERE sh.person_id = ${pid} AND t.confirmed = 1 AND t.type = 'INCOME'))`;
const khataOut = (pid) => `((SELECT COALESCE(SUM(t.amount), 0) FROM txns t WHERE t.person_id = ${pid} AND t.confirmed = 1 AND t.type = 'EXPENSE')` +
  ` + (SELECT COALESCE(SUM(sh.amount), 0) FROM txn_shares sh JOIN txns e ON e.id = sh.txn_id WHERE sh.person_id = ${pid} AND e.confirmed = 1 AND e.type = 'EXPENSE'))`;

function personBalances(includeArchived = false) {
  return q(`SELECT p.*, ${khataOut('p.id')} - ${khataRefunds('p.id')} AS given, ${khataIn('p.id')} AS got,
      (SELECT COUNT(*) FROM txns t WHERE t.confirmed = 1 AND (t.person_id = p.id OR t.id IN (SELECT txn_id FROM txn_shares WHERE person_id = p.id))) AS n,
      (SELECT MAX(t.time) FROM txns t WHERE t.confirmed = 1 AND (t.person_id = p.id OR t.id IN (SELECT txn_id FROM txn_shares WHERE person_id = p.id))) AS last_t
    FROM people p ${includeArchived ? '' : 'WHERE p.archived = 0'}
    ORDER BY given - got = 0, last_t IS NULL, last_t DESC, p.name COLLATE NOCASE`).map((r) => ({ ...r, balance: r.given - r.got }));
}

/** Entries with what a list shows of them. [where] uses t (txns). */
function rows(where, args, limit = 300, offset = 0) {
  return q(`SELECT t.*, a.name AS account_name, ta.name AS to_name, c.name AS cat_name, c.icon AS cat_icon, pc.name AS parent_name,
      a.institution AS acc_inst, a.bank_icon AS acc_bicon, a.type AS acc_type, ta.institution AS to_inst, ta.bank_icon AS to_bicon, ta.type AS to_type,
      pe.name AS person_name, ${sharesOf('t.id')} AS shared, rc.name AS refund_cat, rc.icon AS refund_icon,
      (SELECT GROUP_CONCAT(l.name, ', ') FROM txn_labels x JOIN labels l ON l.id = x.label_id WHERE x.txn_id = t.id) AS label_names
    FROM txns t LEFT JOIN accounts a ON a.id = t.account_id LEFT JOIN accounts ta ON ta.id = t.to_account_id
    LEFT JOIN categories c ON c.id = t.category_id LEFT JOIN categories pc ON pc.id = c.parent_id LEFT JOIN people pe ON pe.id = t.person_id
    LEFT JOIN txns ro ON ro.id = t.refund_of LEFT JOIN categories rc ON rc.id = ro.category_id
    WHERE ${where} ORDER BY t.time DESC, t.id DESC LIMIT ${limit} OFFSET ${offset}`, args);
}

const categories = () => q('SELECT * FROM categories ORDER BY sort, name COLLATE NOCASE');
const khataIds = () => new Set(q(`SELECT id FROM categories WHERE khata = 1 OR parent_id IN (SELECT id FROM categories WHERE khata = 1)`).map((r) => r.id));

// ------------------------------------------------------------------ writes (as Repo.kt does them)

function inTx(fn) {
  db.run('BEGIN');
  try { const r = fn(); db.run('COMMIT'); return r; } catch (e) { db.run('ROLLBACK'); throw e; }
}

/** Saves an entry from the editor; saving one that waited in the Inbox confirms it. */
function saveTxn(t, labels, shares) {
  return inTx(() => {
    const transfer = t.type === 'TRANSFER';
    const v = {
      type: t.type, amount: t.amount, account_id: t.account_id,
      to_account_id: transfer ? t.to_account_id : null,
      category_id: transfer ? null : t.category_id,
      time: t.time, payee: (t.payee || '').trim(), note: (t.note || '').trim(),
      person_id: transfer ? null : t.person_id, place: (t.place || '').trim(),
      confirmed: 1, needs_review: 0, sugg_kind: null, sugg_txn: null,
      refund_of: t.type === 'REFUND' ? t.refund_of ?? null : null,
    };
    if (t.category_id != null || transfer) v.to_sort = 0;
    let id = t.id;
    if (id) {
      if (v.refund_of == null) run('DELETE FROM refund_parts WHERE refund_id = ?', [id]);
      run(`UPDATE txns SET ${Object.keys(v).map((k) => k + ' = ?').join(', ')} WHERE id = ?`, [...Object.values(v), id]);
    } else {
      id = newId();
      const all = { id, ...v, source: 'MANUAL', acct_guess: 0 };
      run(`INSERT INTO txns (${Object.keys(all).join(',')}) VALUES (${Object.keys(all).map(() => '?').join(',')})`, Object.values(all));
    }
    if (labels) {
      run('DELETE FROM txn_labels WHERE txn_id = ?', [id]);
      for (const l of labels) run('INSERT OR IGNORE INTO txn_labels(txn_id, label_id) VALUES (?, ?)', [id, l]);
    }
    if (shares) {
      run('DELETE FROM txn_shares WHERE txn_id = ?', [id]);
      const khata = khataIds();
      const ok = ['EXPENSE', 'INCOME', 'REFUND'].includes(t.type) && !khata.has(t.category_id);
      if (ok && shares.reduce((s, x) => s + x.amount, 0) <= t.amount) {
        for (const s of shares) if (s.amount > 0) run('INSERT INTO txn_shares(txn_id, person_id, amount) VALUES (?, ?, ?)', [id, s.person_id, s.amount]);
      }
    }
    return id;
  });
}

function confirm(ids) {
  if (!ids.length) return;
  run(`UPDATE txns SET confirmed = 1, needs_review = 0, sugg_kind = NULL, sugg_txn = NULL WHERE confirmed = 0 AND id IN (${ids.map(Number).join(',')})`);
}

function deleteTxn(id) {
  inTx(() => {
    run("UPDATE sms_log SET status = 'DELETED', txn_id = NULL WHERE txn_id = ?", [id]);
    run('DELETE FROM refund_parts WHERE expense_id = ? OR refund_id = ?', [id, id]);
    run('UPDATE txns SET category_id = COALESCE(category_id, (SELECT category_id FROM txns WHERE id = ?)), refund_of = NULL WHERE refund_of = ?', [id, id]);
    run('UPDATE txns SET sugg_kind = NULL, sugg_txn = NULL WHERE sugg_txn = ?', [id]);
    run('DELETE FROM txn_labels WHERE txn_id = ?', [id]);
    run('DELETE FROM txn_shares WHERE txn_id = ?', [id]);
    if (hasTable('txn_items')) run('DELETE FROM txn_items WHERE txn_id = ?', [id]);
    run('DELETE FROM fuel_logs WHERE txn_id = ?', [id]);
    run('DELETE FROM txns WHERE id = ?', [id]);
  });
}

function savePerson(name) {
  const id = newId();
  run('INSERT INTO people(id, name, phone, note, archived, created) VALUES (?, ?, ?, ?, 0, ?)', [id, name.trim(), '', '', Date.now()]);
  return id;
}

// ------------------------------------------------------------------ screens

let view = 'home';
const state = { ym: thisMonth(), records: { ym: thisMonth(), day: '', account: '', category: '', type: '', person: '', label: '', text: '', limit: 300 }, reportType: 'EXPENSE', drill: null };

function updateInboxCount() {
  if (!db) return;
  const n = val('SELECT COUNT(*) AS n FROM txns WHERE confirmed = 0');
  $('#inboxCount').textContent = n ? n : '';
}

function render() {
  if (!db) return;
  document.querySelectorAll('.side a').forEach((a) => a.classList.toggle('on', a.dataset.view === view));
  updateInboxCount();
  const main = $('#main');
  ({ home: viewHome, inbox: viewInbox, records: viewRecords, reports: viewReports, khata: viewKhata, accounts: viewAccounts, items: viewItems }[view] || viewHome)(main);
}

/** "‹ December 2026 ›" */
function monthSwitch(ym, onChange) {
  const el = document.createElement('div');
  el.className = 'month';
  el.innerHTML = `<button data-m="-1" aria-label="Previous month">‹</button><strong>${monthLabel(ym)}</strong><button data-m="1" aria-label="Next month">›</button>`;
  el.addEventListener('click', (e) => { const m = e.target.closest('[data-m]')?.dataset.m; if (m) onChange(shiftMonth(ym, Number(m))); });
  return el;
}
function header(main, title, extra) {
  const h = document.createElement('div');
  h.className = 'head';
  h.innerHTML = `<h2>${title}</h2>`;
  if (extra) h.append(extra);
  main.append(h);
  return h;
}

const acctColor = (c) => (c ? '#' + ((c >>> 0) & 0xffffff).toString(16).padStart(6, '0') : 'var(--cover-2)');
const signed = (r) => (r.type === 'INCOME' || r.type === 'REFUND' ? r.amount : r.type === 'TRANSFER' ? 0 : -r.amount);

function rowHtml(r) {
  const inflow = r.type === 'INCOME' || r.type === 'REFUND';
  const amt = inflow ? `<span class="inc">${money(r.amount, true)}</span>` : r.type === 'TRANSFER' ? money(r.amount) : money(-r.amount);
  const catName = r.cat_name || r.refund_cat;
  const ic = r.type === 'TRANSFER' ? '🔁' : iconHtml(r.cat_icon || r.refund_icon, catName ? esc(catName[0].toUpperCase()) : '❔');
  const from = acctLabel(r.account_name, r.acc_inst, r.acc_bicon, r.acc_type);
  const cat = r.type === 'TRANSFER' ? `${from} → ${acctLabel(r.to_name, r.to_inst, r.to_bicon, r.to_type)}`
    : `${esc(r.parent_name ? r.parent_name + ' › ' : '')}${esc(r.refund_cat && !r.cat_name ? 'Refund · ' + r.refund_cat : r.cat_name || 'Uncategorised')}`;
  const tags = [
    r.confirmed ? '' : '<span class="tag wait">waiting</span>',
    r.person_name ? `<span class="tag">🤝 ${esc(r.person_name)}</span>` : '',
    r.shared ? `<span class="tag">yours ${money(r.amount - r.shared)}</span>` : '',
    r.label_names ? `<span class="tag">🔖 ${esc(r.label_names)}</span>` : '',
  ].join('');
  const title = r.payee || r.note || (r.type === 'TRANSFER' ? 'Transfer' : r.cat_name) || '—';
  const sub = [cat, r.type === 'TRANSFER' ? '' : from, r.payee && r.note ? esc(r.note) : ''].filter(Boolean).join(' · ');
  return `<div class="row" data-id="${r.id}" tabindex="0">
    <div class="chipicon ${inflow ? 'in' : r.type === 'TRANSFER' ? 'tr' : ''}">${ic}</div>
    <div class="r-main"><div class="r-title">${esc(title)}${tags}</div><div class="r-sub">${sub}</div></div>
    <div class="r-amt">${amt}<span class="t">${timeLabel(r.time)}</span></div></div>`;
}

/** Entries by day, each day with its net. */
function ledgerHtml(list) {
  if (!list.length) return '<div class="ledger"><div class="empty">Nothing here yet. Press N to add an entry.</div></div>';
  let html = '<div class="ledger">';
  let day = '';
  const nets = {};
  for (const r of list) { const d = dayLabel(r.time); nets[d] = (nets[d] || 0) + (r.confirmed ? signed(r) : 0); }
  for (const r of list) {
    const d = dayLabel(r.time);
    if (d !== day) { day = d; html += `<div class="day"><span>${d}</span><span>${nets[d] ? money(nets[d], true) : ''}</span></div>`; }
    html += rowHtml(r);
  }
  return html + '</div>';
}

function bindRows(el) {
  el.querySelectorAll('.row[data-id], tr.row[data-id]').forEach((row) => {
    row.addEventListener('click', () => openEditor(Number(row.dataset.id)));
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter') openEditor(Number(row.dataset.id)); });
  });
}

/** Each day's spending this month (expenses outside udhaar and left-out accounts, your part only). */
function dailySpend([start, end]) {
  const rows = q(`SELECT CAST((time - ?) / ${DAY} AS INTEGER) AS d, SUM(amount - ${SHARES_HERE}) AS s FROM txns
    WHERE type = 'EXPENSE' AND confirmed = 1 AND time >= ? AND time < ? AND account_id NOT IN ${NO_STATS}
    AND COALESCE(category_id, 0) NOT IN ${KHATA_CATS} GROUP BY d`, [start, start, end]);
  const n = Math.round((end - start) / DAY);
  const out = new Array(n).fill(0);
  for (const r of rows) if (r.d >= 0 && r.d < n) out[r.d] = r.s;
  return out;
}

function viewHome(main) {
  main.innerHTML = '';
  header(main, 'Home', monthSwitch(state.ym, (m) => { state.ym = m; render(); }));
  const range = monthRange(state.ym);
  const t = totals(range);
  const accts = accountsWithBalance();
  const waiting = val('SELECT COUNT(*) AS n FROM txns WHERE confirmed = 0');
  const days = dailySpend(range);
  const maxDay = Math.max(1, ...days);
  const now = new Date();
  const isNow = state.ym === thisMonth();
  const used = t.income > 0 ? t.expense / t.income : (t.expense > 0 ? 1.01 : 0);
  const left = t.income - t.expense;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <section class="strip">
      <div class="strip-top">
        <div><div class="big-label">Spent in ${monthLabel(state.ym).split(' ')[0]}</div><div class="big">${money(t.expense)}</div></div>
        <div class="figs">
          <div class="fig"><div class="v inc">${money(t.income)}</div><div class="l">Income</div></div>
          <div class="fig"><div class="v" style="color:${left < 0 ? 'var(--brick)' : 'var(--ink)'}">${money(left)}</div><div class="l">${left < 0 ? 'Over income' : 'Left'}</div></div>
        </div>
      </div>
      <div class="meter" title="Spent out of income"><i class="${used > 1 ? 'over' : ''}" style="width:${Math.min(100, used * 100)}%"></i></div>
      <div class="meter-note"><span>${t.income > 0 ? Math.round(used * 100) + '% of income spent' : 'No income yet this month'}</span><span>${isNow ? `Day ${now.getDate()} of ${days.length}` : ''}</span></div>
      <div class="days">${days.map((v, i) => `<b data-day="${i + 1}" class="${isNow && i === now.getDate() - 1 ? 'today' : v ? 'has' : ''}" style="height:${Math.max(2, v / maxDay * 100)}%" data-t="${i + 1} ${monthLabel(state.ym).split(' ')[0].slice(0, 3)}: ${money(v)}"></b>`).join('')}</div>
      <div class="days-axis"><span>1</span><span>${Math.ceil(days.length / 2)}</span><span>${days.length}</span></div>
    </section>
    ${waiting ? `<div class="banner">📥 <span><strong>${waiting}</strong> ${waiting === 1 ? 'entry waits' : 'entries wait'} in the Inbox for you to confirm.</span><a href="#inbox">Open Inbox</a></div>` : ''}
    <div class="cols">
      <div><h3>Latest entries</h3><div id="latest"></div></div>
      <div>
        <div class="panel"><h3>Accounts</h3>${accts.filter((a) => !a.excluded).map((a) => `
          <div class="mini" data-a="${a.id}"><span class="mini-ic">${acctBadge(a.name, a.institution, a.bank_icon, a.type)}</span><span class="n">${esc(a.name)}</span><span class="v ${a.balance < 0 ? 'neg' : ''}">${money(a.balance)}</span></div>`).join('')}
          <div class="mini" style="cursor:default;border-top:1px solid var(--line);margin-top:4px"><span></span><strong>Total</strong><strong>${money(accts.filter((a) => !a.excluded).reduce((s, a) => s + a.balance, 0))}</strong></div>
        </div>
        <div class="panel"><h3>Where it went</h3>${categoryTotals(range, 'EXPENSE').filter((c) => c.total > 0).slice(0, 6).map((c) => `
          <div class="mini" data-c="${c.cid ?? ''}"><span class="mini-ic">${c.cicon}</span><span class="n">${esc(c.cname)}</span><span class="v">${money(c.total)}</span></div>`).join('') || '<div class="muted small">No spending yet.</div>'}
        </div>
      </div>
    </div>`;
  main.append(wrap);
  const l = $('#latest', main);
  l.innerHTML = ledgerHtml(rows('t.confirmed = 1', [], 20));
  bindRows(l);
  wrap.querySelectorAll('[data-a]').forEach((el) => el.addEventListener('click', () => {
    Object.assign(state.records, { ym: '', day: '', account: el.dataset.a, person: '', category: '', type: '', label: '', text: '' }); go('records');
  }));
  // A day's bar: that day's entries.
  wrap.querySelectorAll('.days b[data-day]').forEach((el) => el.addEventListener('click', () => {
    const [y, m] = state.ym.split('-').map(Number);
    Object.assign(state.records, { ym: state.ym, day: String(new Date(y, m - 1, Number(el.dataset.day)).getTime()), account: '', person: '', category: '', type: '', label: '', text: '' });
    go('records');
  }));
  wrap.querySelectorAll('[data-c]').forEach((el) => el.addEventListener('click', () => {
    if (!el.dataset.c) return;
    Object.assign(state.records, { ym: state.ym, day: '', category: el.dataset.c, account: '', person: '', type: '', label: '', text: '' }); go('records');
  }));
}

function viewInbox(main) {
  const list = q(`SELECT t.*, a.name AS account_name, ta.name AS to_name, c.name AS cat_name, c.icon AS cat_icon,
      a.institution AS acc_inst, a.bank_icon AS acc_bicon, a.type AS acc_type, ta.institution AS to_inst, ta.bank_icon AS to_bicon, ta.type AS to_type,
      (SELECT s.body FROM sms_log s WHERE s.txn_id = t.id ORDER BY s.time LIMIT 1) AS body,
      (SELECT s.sender FROM sms_log s WHERE s.txn_id = t.id ORDER BY s.time LIMIT 1) AS sender
    FROM txns t LEFT JOIN accounts a ON a.id = t.account_id LEFT JOIN accounts ta ON ta.id = t.to_account_id LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.confirmed = 0 ORDER BY t.time DESC`);
  const cats = categories();
  main.innerHTML = '';
  header(main, 'Inbox');
  main.insertAdjacentHTML('beforeend', `<p class="muted" style="margin:-8px 0 16px">Read from SMS, payment apps and mail on the phone. They count once you confirm them. Questions the phone asks (same payment? which account?) are answered on the phone.</p>`);
  if (!list.length) { main.insertAdjacentHTML('beforeend', '<div class="ledger"><div class="empty">Nothing waiting. New payments from your SMS and mail show up here.</div></div>'); return; }
  const box = document.createElement('div');
  box.className = 'ledger';
  box.innerHTML = `<table class="list"><tr><th>When</th><th>Payment</th><th>Category</th><th class="amt">Amount</th><th></th></tr>${list.map((r) => {
    const catType = r.type === 'REFUND' ? 'EXPENSE' : r.type;
    const opts = r.type === 'TRANSFER' ? '<span class="muted small">Transfer</span>' : `<select data-cat="${r.id}"><option value="">Uncategorised</option>${catOptions(cats, catType, r.category_id)}</select>`;
    const amt = r.type === 'INCOME' || r.type === 'REFUND' ? `<span class="inc">${money(r.amount, true)}</span>` : money(r.type === 'TRANSFER' ? r.amount : -r.amount);
    return `<tr data-id="${r.id}"><td class="small" style="width:120px;white-space:nowrap">${dayLabel(r.time).replace(/, \d{4}$/, '')}<br><span class="muted">${timeLabel(r.time)}</span></td>
      <td><strong>${esc(r.payee || '—')}</strong> <span class="muted small">${acctLabel(r.account_name, r.acc_inst, r.acc_bicon, r.acc_type)}${r.type === 'TRANSFER' ? ' → ' + acctLabel(r.to_name, r.to_inst, r.to_bicon, r.to_type) : ''}</span>${r.sugg_kind ? '<span class="tag wait">question on phone</span>' : ''}
        <div class="inbox-msg">${esc((r.body || '').slice(0, 200))}</div></td>
      <td style="width:230px">${opts}</td><td class="amt" style="font-weight:600">${amt}</td>
      <td style="width:190px;white-space:nowrap;text-align:right"><button class="primary" data-ok="${r.id}">Confirm</button> <button data-edit="${r.id}">Edit</button> <button class="ghost danger" data-del="${r.id}" aria-label="Delete">🗑</button></td></tr>`;
  }).join('')}</table>`;
  main.append(box);
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.ok) {
      const id = Number(b.dataset.ok);
      const sel = box.querySelector(`select[data-cat="${id}"]`);
      inTx(() => {
        if (sel) run('UPDATE txns SET category_id = ?, to_sort = CASE WHEN ? IS NULL THEN to_sort ELSE 0 END WHERE id = ?', [sel.value ? Number(sel.value) : null, sel.value || null, id]);
        confirm([id]);
      });
      changed(); render(); toast('Confirmed');
    } else if (b.dataset.edit) openEditor(Number(b.dataset.edit));
    else if (b.dataset.del && window.confirm("Delete this entry? Its message is remembered, so it won't come back.")) { deleteTxn(Number(b.dataset.del)); changed(); render(); toast('Deleted'); }
  });
}

function catOptions(cats, type, selected) {
  const tops = cats.filter((c) => c.type === type && c.parent_id == null);
  let html = '';
  for (const p of tops) {
    html += `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${icon(p.icon, '')} ${esc(p.name)}</option>`;
    for (const s of cats.filter((c) => c.parent_id === p.id)) html += `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>&nbsp;&nbsp;&nbsp;↳ ${esc(s.name)}</option>`;
  }
  return html;
}

function viewRecords(main) {
  const f = state.records;
  const accts = accountsWithBalance(true);
  const cats = categories();
  const people = q('SELECT id, name FROM people ORDER BY name COLLATE NOCASE');
  const labels = q('SELECT id, name FROM labels ORDER BY name COLLATE NOCASE');
  const where = ['t.confirmed = 1'];
  const args = [];
  if (f.day) {
    const d0 = new Date(Number(f.day));
    const d1 = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + 1).getTime();
    where.push('t.time >= ? AND t.time < ?'); args.push(Number(f.day), d1);
  } else if (f.ym) { const [s, e] = monthRange(f.ym); where.push('t.time >= ? AND t.time < ?'); args.push(s, e); }
  if (f.account) { where.push('(t.account_id = ? OR t.to_account_id = ?)'); args.push(Number(f.account), Number(f.account)); }
  if (f.category) where.push(`t.category_id IN ${withSubs(f.category)}`);
  if (f.type) { where.push('t.type = ?'); args.push(f.type); }
  if (f.label) { where.push('t.id IN (SELECT txn_id FROM txn_labels WHERE label_id = ?)'); args.push(Number(f.label)); }
  if (f.person) {
    const p = Number(f.person);
    where.push(`(t.person_id = ${p} OR (t.type = 'REFUND' AND t.person_id IS NULL AND t.id IN (SELECT a.rid FROM ${ALLOC} a JOIN txns e ON e.id = a.eid WHERE e.person_id = ${p} OR e.id IN (SELECT es.txn_id FROM txn_shares es WHERE es.person_id = ${p}))) OR t.id IN (SELECT sh.txn_id FROM txn_shares sh WHERE sh.person_id = ${p}))`);
  }
  if (f.text.trim()) {
    const like = '%' + f.text.trim() + '%';
    const n = parseAmount(f.text);
    const items = hasTable('txn_items') ? ' OR t.id IN (SELECT txn_id FROM txn_items WHERE name LIKE ?)' : '';
    where.push('(t.payee LIKE ? OR t.note LIKE ? OR t.place LIKE ?' + items + (n ? ' OR t.amount = ?' : '') + ')');
    args.push(like, like, like); if (items) args.push(like); if (n) args.push(n);
  }
  const list = rows(where.join(' AND '), args, f.limit);
  const sum = q(`SELECT t.type, SUM(t.amount) AS s, COUNT(*) AS n FROM txns t WHERE ${where.join(' AND ')} GROUP BY t.type`, args);
  const by = Object.fromEntries(sum.map((r) => [r.type, r]));
  const sel = (name, opts, cur) => `<select data-f="${name}">${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const months = [['', 'All time']];
  for (let i = 0; i < 36; i++) { const m = shiftMonth(thisMonth(), -i); months.push([m, monthLabel(m)]); }
  const words = { EXPENSE: 'spent', INCOME: 'income', TRANSFER: 'moved', REFUND: 'refunds' };
  main.innerHTML = '';
  header(main, 'Records');
  main.insertAdjacentHTML('beforeend', `
    <div class="filters">
      <input type="search" data-f="text" aria-label="Search entries" placeholder="Search payee, note or amount" value="${esc(f.text)}">
      ${f.day ? `<button class="daychip" data-clearday="1" title="Show the whole month">${dayLabel(Number(f.day))} ✕</button>` : sel('ym', months, f.ym)}
      ${sel('account', [['', 'All accounts'], ...accts.map((a) => [a.id, a.name])], f.account)}
      <select data-f="category"><option value="">All categories</option>${catOptions(cats, 'EXPENSE', Number(f.category))}${catOptions(cats, 'INCOME', Number(f.category))}</select>
      ${sel('type', [['', 'All types'], ['EXPENSE', 'Expenses'], ['INCOME', 'Income'], ['TRANSFER', 'Transfers'], ['REFUND', 'Refunds']], f.type)}
      ${people.length ? sel('person', [['', 'Anyone'], ...people.map((p) => [p.id, '🤝 ' + p.name])], f.person) : ''}
      ${labels.length ? sel('label', [['', 'Any label'], ...labels.map((l) => [l.id, '🔖 ' + l.name])], f.label) : ''}
    </div>
    <div class="sumline">${['EXPENSE', 'INCOME', 'REFUND', 'TRANSFER'].filter((k) => by[k]).map((k) => `<strong>${money(by[k].s)}</strong> ${words[k]} (${by[k].n})`).join('&nbsp;&nbsp;&nbsp;') || 'No entries match.'}</div>
    <div id="rl"></div>`);
  const rl = $('#rl', main);
  rl.innerHTML = ledgerHtml(list) + (list.length >= f.limit ? '<p style="text-align:center"><button id="more">Show more</button></p>' : '');
  bindRows(rl);
  $('#more', main)?.addEventListener('click', () => { f.limit += 300; render(); });
  $('[data-clearday]', main)?.addEventListener('click', () => { f.day = ''; render(); });
  main.querySelectorAll('[data-f]').forEach((el) => {
    el.addEventListener(el.tagName === 'INPUT' ? 'input' : 'change', () => {
      f[el.dataset.f] = el.value; f.limit = 300;
      if (el.tagName === 'INPUT') { clearTimeout(viewRecords.t); viewRecords.t = setTimeout(() => { render(); const i = $('input[data-f=text]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250); } else render();
    });
  });
}

function viewReports(main) {
  const range = monthRange(state.ym);
  const t = totals(range);
  main.innerHTML = '';
  header(main, 'Reports', monthSwitch(state.ym, (m) => { state.ym = m; state.drill = null; render(); }));
  const months = [];
  for (let i = 5; i >= 0; i--) { const m = shiftMonth(state.ym, -i); months.push({ m, ...totals(monthRange(m)) }); }
  const top = Math.max(1, ...months.map((x) => Math.max(x.expense, x.income)));
  const type = state.reportType;
  const list = categoryTotals(range, type, state.drill?.id ?? null).filter((c) => c.total !== 0);
  const sum = list.reduce((s, c) => s + Math.max(0, c.total), 0) || 1;
  const max = Math.max(1, ...list.map((c) => Math.abs(c.total)));
  const box = document.createElement('div');
  box.innerHTML = `
    <div class="cols" style="margin-top:0;grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
      <section class="strip">
        <div class="strip-top">
          <div><div class="big-label">Spent</div><div class="big">${money(t.expense)}</div></div>
          <div class="figs"><div class="fig"><div class="v inc">${money(t.income)}</div><div class="l">Income</div></div>
          <div class="fig"><div class="v">${money(t.income - t.expense)}</div><div class="l">Saved</div></div></div>
        </div>
      </section>
      <section class="panel">
        <div style="display:flex;align-items:center;margin-bottom:4px"><h3 style="margin:0">Last 6 months</h3>
          <div class="legend" style="margin-left:auto"><span><i style="background:var(--ink)"></i>Spent</span><span><i style="background:var(--leaf);opacity:.75"></i>Income</span></div></div>
        <div class="trend">${months.map((x) => `<div class="m ${x.m === state.ym ? 'on' : ''}" data-m="${x.m}" title="${monthLabel(x.m)}: spent ${money(x.expense)}, income ${money(x.income)}">
          <div class="bars"><i class="e" style="height:${Math.max(1, x.expense / top * 100)}%"></i><i class="n" style="height:${Math.max(1, x.income / top * 100)}%"></i></div>
          <span class="lab">${monthLabel(x.m).slice(0, 3)}</span></div>`).join('')}</div>
      </section>
    </div>
    <section class="panel" style="margin-top:18px">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px;flex-wrap:wrap">
        <div class="seg"><button data-t="EXPENSE" class="${type === 'EXPENSE' ? 'on' : ''}">Spending</button><button data-t="INCOME" class="${type === 'INCOME' ? 'on' : ''}">Income</button></div>
        ${state.drill ? `<button class="ghost" data-back="1">‹ All categories</button><strong>${esc(state.drill.name)}</strong>` : '<span class="muted small">Tap a category to see its subcategories or entries.</span>'}
      </div>
      ${list.length ? list.map((c) => `<div class="catrow" data-cid="${c.cid ?? ''}" data-name="${esc(c.cname)}">
        <div class="chipicon">${c.cicon}</div>
        <div>${esc(c.cname)}<div class="track"><div class="fill" style="width:${Math.max(1.5, Math.abs(c.total) / max * 100)}%"></div></div></div>
        <div class="amt">${money(c.total)}<span class="pct">${c.total > 0 ? Math.round(c.total / sum * 100) + '%' : ''}</span></div></div>`).join('') : '<div class="empty">Nothing this month.</div>'}
      <p class="muted small" style="margin:12px 0 0">Same rules as the phone: refunds come off their expense's category; udhaar, other people's shares and accounts left out of stats aren't counted.</p>
    </section>`;
  main.append(box);
  box.addEventListener('click', (e) => {
    const mb = e.target.closest('.trend .m');
    if (mb) { state.ym = mb.dataset.m; state.drill = null; render(); return; }
    const tb = e.target.closest('[data-t]');
    if (tb) { state.reportType = tb.dataset.t; state.drill = null; render(); return; }
    if (e.target.closest('[data-back]')) { state.drill = null; render(); return; }
    const row = e.target.closest('.catrow');
    if (!row || !row.dataset.cid) return;
    const cid = Number(row.dataset.cid);
    const hasSubs = val('SELECT COUNT(*) AS n FROM categories WHERE parent_id = ?', [cid]);
    if (!state.drill && hasSubs) { state.drill = { id: cid, name: row.dataset.name }; render(); return; }
    if (cid !== UNLINKED_REFUNDS_CAT) { Object.assign(state.records, { ym: state.ym, day: '', category: String(cid), type: '', account: '', person: '', label: '', text: '' }); go('records'); }
  });
}

function viewKhata(main) {
  const list = personBalances();
  const owe = list.filter((p) => p.balance > 0).reduce((s, p) => s + p.balance, 0);
  const owed = list.filter((p) => p.balance < 0).reduce((s, p) => s - p.balance, 0);
  main.innerHTML = '';
  header(main, 'Udhaar khata');
  main.insertAdjacentHTML('beforeend', `
    <section class="strip"><div class="strip-top">
      <div><div class="big-label">They owe you</div><div class="big inc">${money(owe)}</div></div>
      <div class="figs"><div class="fig"><div class="v">${money(owed)}</div><div class="l">You owe</div></div>
      <div class="fig"><div class="v">${list.filter((p) => p.balance !== 0).length}</div><div class="l">Open accounts</div></div></div>
    </div></section>
    <div class="ledger" style="margin-top:18px">${list.length ? `<table class="list"><tr><th>Person</th><th class="amt">Given</th><th class="amt">Got back</th><th class="amt">Balance</th></tr>${list.map((p) => `
      <tr class="row" data-p="${p.id}"><td><strong>${esc(p.name)}</strong><div class="muted small">${p.n} entries${p.last_t ? ', last on ' + dayLabel(p.last_t) : ''}</div></td>
      <td class="amt">${money(p.given)}</td><td class="amt">${money(p.got)}</td>
      <td class="amt" style="font-weight:600">${p.balance === 0 ? '<span class="muted">Settled</span>' : p.balance > 0 ? `<span class="inc">Owes you ${money(p.balance)}</span>` : `You owe ${money(-p.balance)}`}</td></tr>`).join('')}</table>`
      : '<div class="empty">No one yet. Put an expense in an udhaar category, or share one, and choose the person.</div>'}</div>`);
  main.querySelectorAll('tr[data-p]').forEach((tr) => tr.addEventListener('click', () => {
    Object.assign(state.records, { ym: '', day: '', person: tr.dataset.p, account: '', category: '', type: '', label: '', text: '' });
    go('records');
  }));
}

const qtyText = (x) => (Number.isInteger(x) ? String(x) : String(Math.round(x * 1000) / 1000));
const itemCols = () => (colsOf('txn_items').has('unit') ? ', i.unit, i.pack, i.pack_unit' : '');
/** Price per kg / litre (or per piece when the size isn't known), as the phone works it out. */
function perBase(it) {
  const r = it.rate != null ? it.rate : it.qty > 0 ? Math.round(it.amount / it.qty) : null;
  if (r == null) return null;
  const v = Math.round;
  switch (it.unit) {
    case 'kg': return [v(r), 'kg'];
    case 'g': return [v(r * 1000), 'kg'];
    case 'l': return [v(r), 'l'];
    case 'ml': return [v(r * 1000), 'l'];
    default:
      if (!it.pack) return [v(r), 'pc'];
      if (it.pack_unit === 'g') return [v(r * 1000 / it.pack), 'kg'];
      if (it.pack_unit === 'kg') return [v(r / it.pack), 'kg'];
      if (it.pack_unit === 'ml') return [v(r * 1000 / it.pack), 'l'];
      if (it.pack_unit === 'l') return [v(r / it.pack), 'l'];
      return [v(r), 'pc'];
  }
}
const perBaseText = (it) => { const p = perBase(it); return p ? money(p[0]) + '/' + p[1] : ''; };
const qtyLine = (it) => `${qtyText(it.qty)} ${it.unit || 'pc'}${it.pack ? ' of ' + qtyText(it.pack) + ' ' + it.pack_unit : ''} × ${it.rate != null ? money(it.rate) : '?'}`;

/** Items & prices: every time you bought a thing (from bills read on the phone), its rate and where. */
function viewItems(main) {
  main.innerHTML = '';
  header(main, 'Items & prices');
  const box = document.createElement('div');
  box.innerHTML = `<div class="filters"><input type="search" id="itemq" aria-label="Search items" placeholder="Item, e.g. groundnut oil, kitkat" value="${esc(state.itemq || '')}"></div><div id="itemres"></div>`;
  main.append(box);
  const res = $('#itemres', box);
  function show() {
    const words = (state.itemq || '').trim().split(/\s+/).filter(Boolean);
    if (!hasTable('txn_items')) { res.innerHTML = '<div class="ledger"><div class="empty">Update the phone app to keep bill items.</div></div>'; return; }
    if (!words.length) { res.innerHTML = '<div class="ledger"><div class="empty">Type an item. Bills read into entries on the phone (🧾 Bill items) are searched here.</div></div>'; return; }
    const buys = q(`SELECT i.name, i.qty, i.rate, i.amount, i.txn_id${itemCols()}, t.time, t.payee, a.name AS account_name FROM txn_items i JOIN txns t ON t.id = i.txn_id
      LEFT JOIN accounts a ON a.id = t.account_id WHERE ${words.map(() => 'i.name LIKE ?').join(' AND ')} ORDER BY t.time DESC LIMIT 500`, words.map((w) => '%' + w + '%'));
    if (!buys.length) { res.innerHTML = '<div class="ledger"><div class="empty">Nothing bought by that name yet.</div></div>'; return; }
    const groups = new Map();
    for (const b of buys) { const k = b.name.trim().toLowerCase(); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); }
    res.innerHTML = [...groups.values()].map((g) => {
      const last = g[0];
      const per = g.map(perBase).filter(Boolean);
      const base = per[0] && per[0][1];
      const rates = per.filter((p) => p[1] === base).map((p) => p[0]);
      return `<div class="ledger" style="margin-bottom:14px"><div class="day"><span style="color:var(--ink);font-size:14px">${esc(last.name)}</span>
        <span>${rates.length > 1 ? `${money(Math.min(...rates))} – ${money(Math.max(...rates))}/${base} · ` : ''}bought ${g.length}×</span></div>
        ${g.map((b) => `<div class="row" data-id="${b.txn_id}" tabindex="0"><div class="chipicon">🧾</div>
          <div class="r-main"><div class="r-title">${esc(b.payee || '—')}</div><div class="r-sub">${dayLabel(b.time)} · ${qtyLine(b)}${b.account_name ? ' · ' + esc(b.account_name) : ''}</div></div>
          <div class="r-amt">${perBaseText(b) || money(b.amount)}<span class="t">paid ${money(b.amount)}</span></div></div>`).join('')}</div>`;
    }).join('');
    bindRows(res);
  }
  $('#itemq', box).addEventListener('input', (e) => { state.itemq = e.target.value; clearTimeout(viewItems.t); viewItems.t = setTimeout(show, 200); });
  show();
  setTimeout(() => $('#itemq')?.focus(), 0);
}

function viewAccounts(main) {
  const list = accountsWithBalance();
  const shown = list.filter((a) => !a.excluded);
  main.innerHTML = '';
  header(main, 'Accounts');
  main.insertAdjacentHTML('beforeend', `
    <section class="strip"><div class="strip-top">
      <div><div class="big-label">Balance of accounts on Home</div><div class="big">${money(shown.reduce((s, a) => s + a.balance, 0))}</div></div>
    </div></section>
    <div class="ledger" style="margin-top:18px"><table class="list"><tr><th>Account</th><th>Type</th><th class="amt">Balance</th><th class="amt">Waiting in Inbox</th></tr>
    ${list.map((a) => `<tr class="row" data-a="${a.id}"><td><span class="acc acc-lg">${acctBadge(a.name, a.institution, a.bank_icon, a.type)}<strong>${esc(a.name)}</strong></span>${a.excluded ? '<span class="tag">not on Home</span>' : ''}${a.no_stats ? '<span class="tag">not in stats</span>' : ''}</td>
      <td class="muted">${esc(a.type.replace('_', ' ').toLowerCase())}</td><td class="amt" style="font-weight:600;${a.balance < 0 ? 'color:var(--brick)' : ''}">${money(a.balance)}</td><td class="amt muted">${a.waiting ? money(a.waiting, true) : ''}</td></tr>`).join('')}</table></div>
    <p class="muted small">Adding and changing accounts is on the phone for now.</p>`);
  main.querySelectorAll('tr[data-a]').forEach((tr) => tr.addEventListener('click', () => {
    Object.assign(state.records, { ym: '', day: '', account: tr.dataset.a, person: '', category: '', type: '', label: '', text: '' });
    go('records');
  }));
}

// ------------------------------------------------------------------ the entry editor

function openEditor(id, preset = {}) {
  const t = id ? one('SELECT * FROM txns WHERE id = ?', [id]) : null;
  if (id && !t) { toast('That entry is gone'); return; }
  const accts = accountsWithBalance();
  const cats = categories();
  const people = q('SELECT id, name FROM people WHERE archived = 0 ORDER BY name COLLATE NOCASE');
  const labels = q('SELECT id, name FROM labels ORDER BY name COLLATE NOCASE');
  const khata = khataIds();
  const f = {
    id: t?.id || 0, type: t?.type || preset.type || 'EXPENSE', amount: t ? String(t.amount / 100) : '',
    account_id: t?.account_id ?? preset.account_id ?? accts[0]?.id, to_account_id: t?.to_account_id ?? null,
    category_id: t?.category_id ?? null, person_id: t?.person_id ?? null, refund_of: t?.refund_of ?? null,
    payee: t?.payee || '', note: t?.note || '', place: t?.place || '', time: t?.time || Date.now(),
    labels: new Set(id ? q('SELECT label_id FROM txn_labels WHERE txn_id = ?', [id]).map((r) => r.label_id) : []),
    shares: id ? q('SELECT person_id, amount FROM txn_shares WHERE txn_id = ?', [id]) : [],
  };
  const sources = id ? q('SELECT sender, body, time FROM sms_log WHERE txn_id = ? ORDER BY time', [id]) : [];
  const items = id && hasTable('txn_items') ? q(`SELECT i.name, i.qty, i.rate, i.amount${itemCols()} FROM txn_items i WHERE i.txn_id = ? ORDER BY i.sort, i.id`, [id]) : [];
  const sheet = $('#sheet');

  function draw() {
    const catType = f.type === 'REFUND' ? 'EXPENSE' : f.type;
    const showKhata = f.type !== 'TRANSFER' && f.category_id != null && khata.has(f.category_id);
    const canShare = ['EXPENSE', 'INCOME', 'REFUND'].includes(f.type) && !showKhata;
    const linked = f.type === 'REFUND' && f.refund_of ? one('SELECT t.*, c.name AS cat_name FROM txns t LEFT JOIN categories c ON c.id = t.category_id WHERE t.id = ?', [f.refund_of]) : null;
    const amt = parseAmount(f.amount) || 0;
    const theirs = f.shares.reduce((s, x) => s + x.amount, 0);
    sheet.innerHTML = `<h2>${id ? (t.confirmed ? 'Edit entry' : 'Check &amp; confirm') : 'New entry'}<button class="link" data-x="close" aria-label="Close">✕</button></h2>
      ${id && !t.confirmed ? '<div class="banner">📥 Waiting for your confirmation: saving confirms it.</div>' : ''}
      <div class="seg">${['EXPENSE', 'INCOME', 'TRANSFER', 'REFUND'].map((k) => `<button data-type="${k}" class="${f.type === k ? 'on' : ''}">${k[0] + k.slice(1).toLowerCase()}</button>`).join('')}</div>
      <label>Amount (₹) — sums like 120+45 work<input class="amount-in" data-k="amount" value="${esc(f.amount)}" inputmode="decimal" autofocus></label>
        <label>Date &amp; time<input type="datetime-local" data-k="time" value="${localInput(f.time)}"></label>
      <div class="two"><label>${f.type === 'TRANSFER' ? 'From account' : f.type === 'INCOME' || f.type === 'REFUND' ? 'Into account' : 'Account'}
        <select data-k="account_id">${accts.map((a) => `<option value="${a.id}" ${a.id === f.account_id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
        ${f.type === 'TRANSFER' ? `<label>To account<select data-k="to_account_id"><option value="">Choose…</option>${accts.filter((a) => a.id !== f.account_id).map((a) => `<option value="${a.id}" ${a.id === f.to_account_id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>`
        : linked ? `<label>Refund for<div class="source">${esc(linked.payee || '—')} · ${money(linked.amount)} · ${dayLabel(linked.time)} · ${esc(linked.cat_name || '')}</div><button class="link" data-x="unlink">Unlink</button></label>`
        : `<label>Category<select data-k="category_id"><option value="">Uncategorised</option>${catOptions(cats, catType, f.category_id)}</select></label>`}</div>
      ${showKhata ? `<label>Whose udhaar<select data-k="person_id"><option value="">Choose…</option>${people.map((p) => `<option value="${p.id}" ${p.id === f.person_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="new">➕ New person…</option></select></label>` : ''}
      <div class="two"><label>${f.type === 'INCOME' ? 'From' : 'Paid to'}<input data-k="payee" value="${esc(f.payee)}"></label>
        <label>Place<input data-k="place" value="${esc(f.place)}"></label></div>
      <label>Note<input data-k="note" value="${esc(f.note)}"></label>
      ${labels.length ? `<label>Labels<div class="chips">${labels.map((l) => `<span class="chip ${f.labels.has(l.id) ? 'on' : ''}" data-label="${l.id}">🔖 ${esc(l.name)}</span>`).join('')}</div></label>` : ''}
      ${canShare ? `<label>${f.type === 'INCOME' ? 'Part of it is udhaar back (rent + cylinder)' : f.type === 'REFUND' ? 'Part of this refund is theirs' : 'Shared with people (their parts go to their khata)'}
        <div id="shares">${f.shares.map((s, i) => `<div class="two" style="margin-top:4px"><select data-sp="${i}">${people.map((p) => `<option value="${p.id}" ${p.id === s.person_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
          <div style="display:flex;gap:6px"><input data-sa="${i}" value="${s.amount / 100}"><button data-sx="${i}" aria-label="Remove this share">✕</button></div></div>`).join('')}</div>
        <div style="margin-top:6px">${people.length ? '<button data-x="addshare">＋ Person</button>' : ''} <span class="sub">${f.shares.length ? `Theirs ${money(theirs)} · yours ${money(Math.max(0, amt - theirs))}${theirs > amt ? ' <span class="error">more than the amount</span>' : ''}` : ''}</span></div></label>` : ''}
      ${items.length ? `<label>Bill items (${items.length} · ${money(items.reduce((a, b) => a + b.amount, 0))})<div class="source items-list">${items.map((it) => `<div><span>${esc(it.name)}<br><small class="muted">${perBaseText(it)}</small></span><span>${qtyLine(it)}</span><strong>${money(it.amount)}</strong></div>`).join('')}</div></label>` : ''}
      ${sources.length ? `<label>Source<div class="source">${sources.map((s) => esc(s.sender + ' · ' + dayLabel(s.time) + ' ' + timeLabel(s.time) + '\n' + s.body)).join('\n\n')}</div></label>` : ''}
      <p id="err" class="error" role="alert"></p>
      <div class="actions">${id ? '<button class="danger left" data-x="delete">Delete</button>' : ''}<button data-x="close">Cancel</button><button class="primary" data-x="save">${id && !t.confirmed ? '✓ Confirm' : 'Save'}</button></div>`;
  }

  sheet.oninput = (e) => {
    const k = e.target.dataset.k;
    if (k === 'amount' || k === 'payee' || k === 'note' || k === 'place') f[k] = e.target.value;
    if (e.target.dataset.sa != null) f.shares[Number(e.target.dataset.sa)].amount = parseAmount(e.target.value) || 0;
  };
  sheet.onchange = (e) => {
    const k = e.target.dataset.k;
    if (k === 'time') f.time = new Date(e.target.value).getTime() || f.time;
    else if (k === 'account_id' || k === 'to_account_id' || k === 'category_id') { f[k] = e.target.value ? Number(e.target.value) : null; draw(); }
    else if (k === 'person_id') {
      if (e.target.value === 'new') { const n = prompt('Name'); if (n && n.trim()) { f.person_id = savePerson(n); changed(); } draw(); }
      else f.person_id = e.target.value ? Number(e.target.value) : null;
    } else if (e.target.dataset.sp != null) f.shares[Number(e.target.dataset.sp)].person_id = Number(e.target.value);
    else if (e.target.dataset.sa != null) draw();
  };
  sheet.onclick = (e) => {
    const b = e.target.closest('[data-type],[data-x],[data-label],[data-sx]');
    if (!b) return;
    if (b.dataset.type) { f.type = b.dataset.type; if (f.type !== 'REFUND') f.refund_of = null; const ok = cats.find((c) => c.id === f.category_id); if (ok && ok.type !== (f.type === 'REFUND' ? 'EXPENSE' : f.type)) f.category_id = null; draw(); return; }
    if (b.dataset.label) { const l = Number(b.dataset.label); f.labels.has(l) ? f.labels.delete(l) : f.labels.add(l); draw(); return; }
    if (b.dataset.sx != null) { f.shares.splice(Number(b.dataset.sx), 1); draw(); return; }
    const x = b.dataset.x;
    if (x === 'close') closeModal();
    else if (x === 'unlink') { f.refund_of = null; draw(); }
    else if (x === 'addshare') { const used = new Set(f.shares.map((s) => s.person_id)); const p = people.find((pp) => !used.has(pp.id)) || people[0]; f.shares.push({ person_id: p.id, amount: 0 }); draw(); }
    else if (x === 'delete') { if (window.confirm('Delete this entry?')) { deleteTxn(id); changed(); closeModal(); render(); toast('Deleted'); } }
    else if (x === 'save') {
      const amount = parseAmount(f.amount);
      const err = !amount ? 'Enter an amount' : !f.account_id ? 'Choose an account'
        : f.type === 'TRANSFER' && (!f.to_account_id || f.to_account_id === f.account_id) ? "Choose a different 'To' account" : null;
      if (err) { $('#err', sheet).textContent = err; return; }
      const showKhata = f.type !== 'TRANSFER' && f.category_id != null && khata.has(f.category_id);
      saveTxn({ ...f, amount, person_id: showKhata ? f.person_id : null, category_id: f.type === 'REFUND' && f.refund_of ? null : f.category_id },
        [...f.labels], showKhata || f.type === 'TRANSFER' ? [] : f.shares.filter((s) => s.amount > 0));
      changed(); closeModal(); render(); toast(id ? 'Saved' : 'Added');
    }
  };
  draw();
  $('#modal').classList.remove('hidden');
  setTimeout(() => $('input[data-k=amount]', sheet)?.focus(), 30);
}
function closeModal() { $('#modal').classList.add('hidden'); $('#sheet').innerHTML = ''; }

// ------------------------------------------------------------------ start

function go(v) { view = v; if (location.hash !== '#' + v) location.hash = v; else render(); window.scrollTo(0, 0); }
window.addEventListener('hashchange', () => { view = location.hash.slice(1) || 'home'; render(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) closeModal();
  if (e.key === 'n' && !e.ctrlKey && !e.metaKey && $('#modal').classList.contains('hidden') && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); openEditor(0); }
});
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.querySelector('.side').addEventListener('click', (e) => {
  const a = e.target.closest('[data-action]');
  if (!a) return;
  if (a.dataset.action === 'new') openEditor(0);
  if (a.dataset.action === 'apk') downloadApk();
  if (a.dataset.action === 'sync') sync().then((r) => r && toast(`Synced: ${r.pulled} came, ${r.pushed} sent`)).catch(() => {});
  if (a.dataset.action === 'logout' && window.confirm('Sign out of this browser? Changes not sent yet are lost.')) logout();
});

/** The newest APK from your cloud (the same one the phone's Update button gets). */
async function downloadApk() {
  try {
    toast('Downloading the app…');
    const tok = await token();
    const cfg = store.cfg;
    const base = cfg.url.replace(/\/+$/, '') + '/storage/v1/object/authenticated/apk/';
    const head = { apikey: cfg.key, Authorization: 'Bearer ' + tok };
    let name = 'hisaab.apk';
    try {
      const v = await (await fetch(base + 'version.json?t=' + Date.now(), { headers: head })).json();
      if (v.versionName) name = 'hisaab-' + v.versionName + '.apk';
    } catch (e) { /* the name is only a nicety */ }
    const r = await fetch(base + 'hisaab.apk', { headers: head });
    if (!r.ok) throw new Error('No app in your cloud yet (' + r.status + ')');
    const blob = new Blob([await r.blob()], { type: 'application/vnd.android.package-archive' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 10000);
    toast('Downloaded ' + name + ': open it on the phone to install');
  } catch (e) { toast(e.message); }
}

async function logout() {
  if (store.session) { await idbDel(dbKey()); await idbDel(metaKey()); }
  store.session = null;
  db = null;
  showLogin();
}
function showLogin(msg = '') {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  const cfg = store.cfg;
  const f = $('#loginForm');
  f.url.value = cfg.url; f.key.value = cfg.key;
  // Your project is built in: only email and password, unless you open "another project".
  const own = cfg.url === DEFAULT_CFG.url && cfg.key === DEFAULT_CFG.key;
  $('#projectFields').classList.toggle('hidden', own);
  $('#otherProject').classList.toggle('hidden', !own);
  $('#loginMsg').textContent = msg;
}
$('#otherProject').addEventListener('click', (e) => { e.preventDefault(); $('#projectFields').classList.remove('hidden'); $('#otherProject').classList.add('hidden'); });
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  $('#loginMsg').textContent = 'Signing in…';
  try {
    store.cfg = { url: f.url.value.trim(), key: f.key.value.trim() };
    await signIn(f.email.value.trim(), f.password.value);
    f.password.value = '';
    await start();
  } catch (err) { $('#loginMsg').textContent = err.message; }
});

async function start() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#main').innerHTML = '<div class="empty">Opening your Hisaab…</div>';
  if (!SQL) SQL = await initSqlJs({ locateFile: (f) => 'https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/' + f });
  const saved = await idbGet(dbKey());
  const m = await idbGet(metaKey());
  if (saved && m) { db = new SQL.Database(saved); meta = m; installTriggers(); view = location.hash.slice(1) || 'home'; render(); }
  try {
    if (!saved) $('#main').innerHTML = '<div class="empty">Bringing your data from the cloud (first time can take a minute)…</div>';
    await sync();
    view = location.hash.slice(1) || 'home';
    render();
  } catch (e) {
    if (!db) $('#main').innerHTML = `<div class="empty card">${esc(e.message)}</div>`;
  }
  setInterval(() => { if (document.visibilityState === 'visible') sync().catch(() => {}); }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync().catch(() => {}); });
}

(async () => {
  if (store.session) await start();
  else showLogin();
})();
