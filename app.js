import { firebaseConfig } from './config.js';
import { FireStore } from './cloud.js';
const APP_VERSION = 'v37';

/* ───────────── defaults ───────────── */
const DEFAULT_SETTINGS = {
  startDate: todayStr().slice(0, 8) + '01',
  startBalance: 0,
  currency: 'AUD',
  categories: ['Groceries', 'Eating out', 'Necessities', 'Entertainment', 'Transport', 'Uber&Lime', 'etc'],
  fixedCats: ['Rent', 'Bill', 'Phone', 'Gym'],
  jobs: [{ id: 'j1', name: 'Job 1', rate: 30, satL: 1.25, sunL: 1.5, otL: 1.5, payg: 0, super: 0.12 }],
  recurring: [],
};
const PALETTE = ['#1f6f5c', '#d97706', '#2563eb', '#be185d', '#7c3aed', '#0891b2', '#65a30d', '#b45309', '#64748b', '#dc2626', '#0d9488', '#9333ea'];
const FIXED_COLOR = '#8b8f97';

/* ───────────── utils ───────────── */
function pad(n) { return String(n).padStart(2, '0'); }
function dstr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function todayStr() { return dstr(new Date()); }
function parseD(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function ym(s) { return s.slice(0, 7); }
function addMonths(ymStr, k) { const [y, m] = ymStr.split('-').map(Number); const d = new Date(y, m - 1 + k, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
function daysInMonth(ymStr) { const [y, m] = ymStr.split('-').map(Number); return new Date(y, m, 0).getDate(); }
function monthName(ymStr) { const [y, m] = ymStr.split('-').map(Number); return `${y}년 ${m}월`; }
const money = (v, sign = false) => {
  const s = Math.abs(v).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? '−$' : (sign && v > 0 ? '+$' : '$')) + s;
};
const money0 = v => money(v); // 모든 금액을 센트 단위까지 표시
const r2 = v => Math.round(v * 100) / 100;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** "12.3+4.5-1" → 15.8 ; returns null if invalid */
function evalAmt(s) {
  s = String(s).replace(/\s|\$|,/g, '');
  if (!s || !/^[-+]?\d*\.?\d+([+-]\d*\.?\d+)*$/.test(s)) return null;
  return r2((s.match(/[-+]?\d*\.?\d+/g) || []).reduce((a, x) => a + parseFloat(x), 0));
}
function payCalc(p) {
  const ord = p.ord * p.rate, sat = p.sat * p.rate * p.satL, sun = p.sun * p.rate * p.sunL, ot = p.ot * p.rate * p.otL;
  const gross = ord + sat + sun + ot, tax = gross * p.payg;
  return { ord, sat, sun, ot, gross: r2(gross), tax: r2(tax), net: r2(gross - tax), sup: r2((ord + sat + sun) * p.super) }; // Super는 초과근무 제외(OTE)
}

/* ───────────── stores ───────────── */
class LocalStore {
  constructor() { this.key = 'fin-local-v1'; this.mode = 'local'; }
  _load() { try { return JSON.parse(localStorage.getItem(this.key)) || null; } catch { return null; } }
  _save(d) { try { localStorage.setItem(this.key, JSON.stringify(d)); } catch (e) { toast('저장 실패: ' + e.message); } }
  async start(onData) {
    this.onData = onData;
    this.d = this._load() || { settings: structuredClone(DEFAULT_SETTINGS), tx: {} };
    this.user = { name: '이 기기' };
    onData({ settings: this.d.settings, tx: Object.values(this.d.tx), user: this.user, fresh: !this._load() });
  }
  _emit() { this._save(this.d); this.onData({ settings: this.d.settings, tx: Object.values(this.d.tx), user: this.user }); }
  async saveTx(t) { this.d.tx[t.id] = t; this._emit(); }
  async saveMany(list) { list.forEach(t => this.d.tx[t.id] = t); this._emit(); }
  async deleteTx(id) { delete this.d.tx[id]; this._emit(); }
  async saveSettings(s) { this.d.settings = s; this._emit(); }
  async wipe() { this.d = { settings: structuredClone(DEFAULT_SETTINGS), tx: {} }; this._emit(); try { localStorage.removeItem('fin-files-v1'); } catch { } }
  _files() { try { return JSON.parse(localStorage.getItem('fin-files-v1')) || {}; } catch { return {}; } }
  async saveFile(id, f) { const a = this._files(); a[id] = { id, ...f }; try { localStorage.setItem('fin-files-v1', JSON.stringify(a)); } catch (e) { throw new Error('이 기기 저장 공간이 부족해요'); } }
  async getFile(id) { return this._files()[id] || null; }
  async deleteFile(id) { const a = this._files(); delete a[id]; localStorage.setItem('fin-files-v1', JSON.stringify(a)); }
}

/* ───────────── state ───────────── */
const S = { tab: 'home', month: ym(todayStr()), settings: null, tx: [], user: null, listFilter: 'all', editing: null, kind: 'expense', cat: null, ready: false };
let store;
const $ = s => document.querySelector(s);
const view = $('#view');

function setSync(cls) { const el = $('#syncDot'); el.className = 'sync ' + cls; $('#syncText').textContent = { ok: store?.encrypted ? '동기화됨 · 암호화' : '동기화됨', pending: '업로드 중…', local: '로컬 모드', off: '오프라인' }[cls] || ''; el.title = { ok: '클라우드 동기화됨 (기기에서 암호화)', pending: '변경 사항 업로드 중', local: '로컬 모드 (이 기기에만 저장)', off: '오프라인 — 연결되면 자동 업로드' }[cls] || ''; }
function toast(msg, ms = 2200, action) {
  const t = $('#toast'); t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="toast-act">${esc(action.label)}</button>` : ''}`; t.hidden = false;
  if (action) t.querySelector('.toast-act').onclick = () => { t.hidden = true; action.fn(); };
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, action ? Math.max(ms, 5000) : ms);
}
/** 저장·삭제 후 5초간 '되돌리기' 버튼 */
function undoable(msg, undoFn) { toast(msg, 5000, { label: '되돌리기', fn: async () => { await undoFn(); toast('되돌렸어요'); } }); }
/** 최근 90일 동안 3번 이상 같은 카테고리·금액으로 쓴 지출 = 자주 쓰는 항목 */
function favorites(n = 8) {
  const since = dstr(new Date(Date.now() - 90 * 864e5)), cnt = {};
  for (const t of S.tx) if (t.kind === 'expense' && t.date >= since && t.amount > 0) { const k = t.cat + '|' + t.amount; cnt[k] = (cnt[k] || 0) + 1; }
  return Object.entries(cnt).filter(([, c]) => c >= 3).sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([k, c]) => { const i = k.lastIndexOf('|'); return { cat: k.slice(0, i), amount: +k.slice(i + 1), count: c }; })
    .filter(f => S.settings.categories.includes(f.cat));
}
function favHTML() {
  const f = favorites(); if (!f.length) return '';
  return `<div class="fav-row"><span class="fav-lbl">자주 쓰는 항목 · 한 번 누르면 바로 저장</span>${f.map(x => `<button type="button" class="fav" data-fav="${esc(x.cat)}|${x.amount}" title="최근 90일 ${x.count}회"><i style="background:${colorOf(x.cat)}"></i>${esc(x.cat)} <b>${money(x.amount)}</b></button>`).join('')}</div>`;
}
async function addFav(el, date) {
  const v = el.dataset.fav, i = v.lastIndexOf('|'), t = { id: uid(), ts: Date.now(), date: date || todayStr(), kind: 'expense', cat: v.slice(0, i), amount: +v.slice(i + 1), memo: '' };
  await store.saveTx(t);
  undoable(`${+t.date.slice(5, 7)}/${+t.date.slice(8)} ${t.cat} ${money(t.amount)} 저장됨`, () => store.deleteTx(t.id));
}

function colorOf(cat) {
  const s = S.settings; const i = s.categories.indexOf(cat);
  if (i >= 0) return PALETTE[i % PALETTE.length];
  return s.fixedCats.includes(cat) ? FIXED_COLOR : '#94a3b8';
}

/* ───────────── recurring fixed costs ───────────── */
function nextDate(rule, fromStr) {
  const d = parseD(fromStr);
  if (rule.freq === 'weekly' || rule.freq === 'fortnightly') { d.setDate(d.getDate() + (rule.freq === 'weekly' ? 7 : 14)); return dstr(d); }
  const y = d.getFullYear(), m = d.getMonth() + 1;
  const nm = new Date(y, m, 1); const dim = new Date(nm.getFullYear(), nm.getMonth() + 1, 0).getDate();
  return dstr(new Date(nm.getFullYear(), nm.getMonth(), Math.min(rule.dom, dim)));
}
async function runRecurring() {
  const s = structuredClone(S.settings); if (!s.recurring?.length) return;
  const today = todayStr(); const add = []; let changed = false;
  const existing = new Set(S.tx.map(t => t.id));
  for (const r of s.recurring) {
    let guard = 0;
    while (r.next && r.next <= today && guard++ < 120) {
      const id = `rec-${r.id}-${r.next}`;
      if (!existing.has(id)) add.push({ id, date: r.next, kind: 'fixed', cat: r.cat, amount: r.amount, memo: r.memo || '', auto: true });
      r.next = nextDate(r, r.next); changed = true;
    }
  }
  if (add.length) await store.saveMany(add);
  if (changed) await store.saveSettings(s);
  if (add.length) toast(`고정비 ${add.length}건 자동 등록`);
}
function upcomingFixed(month) {
  const today = todayStr(); let sum = 0; const end = month + '-' + pad(daysInMonth(month));
  for (const r of S.settings.recurring || []) {
    let d = r.next, g = 0;
    while (d && d <= end && g++ < 40) { if (d > today && ym(d) === month) sum += r.amount; d = nextDate(r, d); }
  }
  return r2(sum);
}

/* ───────────── calculations ───────────── */
function monthTx(month) { return S.tx.filter(t => ym(t.date) === month && t.kind !== 'loan'); }
function sums(list) {
  const o = { expense: 0, fixed: 0, special: 0, income: 0, byCat: {} };
  for (const t of list) { o[t.kind] = (o[t.kind] || 0) + t.amount; if (t.kind === 'expense' || t.kind === 'fixed') o.byCat[t.cat] = (o.byCat[t.cat] || 0) + t.amount; }
  o.spend = o.expense + o.fixed + o.special; return o; // 특별 지출(여행 등)은 생활비 통계엔 빼고 총지출·저축엔 넣음
}
function balanceThrough(dateStr) {
  const s = S.settings; let b = +s.startBalance || 0;
  for (const t of S.tx) if (t.kind !== 'loan' && t.date >= s.startDate && t.date <= dateStr) b += t.kind === 'income' ? t.amount : -t.amount;
  return r2(b);
}
function openingOf(month) { const prevEnd = addMonths(month, 0) + '-00'; return balanceThrough(prevEnd); }

/* ───────────── views ───────────── */
function render() {
  $('#monthLabel').textContent = monthName(S.month);
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  $('#fab').hidden = !S.ready || S.tab === 'settings' || S.tab === 'super';
  $('.top').style.visibility = S.ready && S.tab !== 'settings' && S.tab !== 'super' ? 'visible' : 'hidden';
  $('#todayM').hidden = S.month === ym(todayStr());
  document.body.classList.toggle('wide', wide());
  document.body.classList.toggle('locked', !S.ready);
  if (!S.ready) return;
  ({ home: renderHome, sheet: renderSheet, list: renderList, income: renderIncome, loans: renderLoans, super: renderSuper, settings: renderSettings })[S.tab]();
}

const mq = window.matchMedia('(min-width: 960px)');
const wide = () => mq.matches;
const WD = ['일', '월', '화', '수', '목', '금', '토'];

function renderHome() {
  const m = S.month, list = monthTx(m), s = sums(list), today = todayStr(), curM = ym(today), set = S.settings;
  const opening = openingOf(m), budget = r2(opening + s.income - s.spend), saving = r2(s.income - s.spend);
  const pct = (a, b) => { if (!b) return '—'; const x = Math.round(a / b * 100); return (x < 0 ? '−' : '') + Math.abs(x) + '%'; };
  const free = m === curM ? freeMoney() : null;
  // 평소 대비 한 줄 (이번 달만)
  let paceLine = '';
  if (m === curM) { const mp = monthPace(); if (mp.avgTo !== null) { const d = mp.cur - mp.avgTo;
    paceLine = Math.abs(d) < 5 ? '생활비는 평소 이맘때와 비슷해요' : `생활비가 평소 이맘때보다 <b class="${d > 0 ? 'neg' : 'pos'}">${money(Math.abs(d))} ${d > 0 ? '많아요' : '적어요'}</b>`; } }
  const big = `<div class="big3">
    <div class="bcard"><div class="bl">${+m.slice(5)}월에 쓴 돈</div><div class="bv num">${money(s.spend)}</div>
      <div class="bs">생활비 <b>${money(s.expense)}</b> + 고정비 <b>${money(s.fixed)}</b>${s.special ? ` + 특별 <b>${money(s.special)}</b>` : ''}</div>${paceLine ? `<div class="bs">${paceLine}</div>` : ''}</div>
    <div class="bcard hl"><div class="bl">${m < curM ? '월말에 남은 돈' : '남은 돈 (Budget)'}</div><div class="bv num ${budget < 0 ? 'neg' : ''}">${money(budget)}</div>
      <div class="bs">월초 ${money(opening)} + 수입 − 쓴 돈</div>${free ? `<button class="bs link-ish" id="freeTile">앞으로 나갈 고정비 빼면 <b>${money(free.value)}</b> ⓘ</button>` : ''}</div>
    <div class="bcard"><div class="bl">수입</div><div class="bv num">${money(s.income)}</div>
      <div class="bs">저축 <b class="${saving < 0 ? 'neg' : 'pos'}">${money(saving)} (${pct(saving, s.income)})</b></div></div>
  </div>`;
  // 어디에 썼나
  const byCat = (kind, cats) => { const o = {}; for (const t of list) if (t.kind === kind) o[t.cat] = (o[t.cat] || 0) + t.amount;
    return Object.entries(o).filter(([, v]) => v).sort((a, b) => b[1] - a[1]); };
  const where = (title, rows, total, color) => `<div class="card wcard"><div class="wh"><b>${title}</b><b class="num">${money(total)}</b></div>
    ${rows.length ? rows.map(([c, v]) => `<div class="wrow"><span class="wn">${esc(c)}</span><span class="wb"><i style="width:${v / rows[0][1] * 100}%;background:${color}"></i></span><span class="wv num">${money(v)}</span><span class="wp num">${pct(v, total)}</span></div>`).join('') : '<div class="empty">없음</div>'}</div>`;
  // 쓴 목록
  const tx = list.filter(t => t.kind !== 'income').sort((a, b) => b.date.localeCompare(a.date) || (b.ts || 0) - (a.ts || 0));
  const byDay = {}; tx.forEach(t => (byDay[t.date] ||= []).push(t));
  const days = Object.entries(byDay);
  const shown = S.homeAll ? days : days.slice(0, 7);
  const listHTML = days.length ? `<table class="plain">${shown.map(([d, ts]) => `<tr class="dh"><th colspan="3">${+d.slice(5, 7)}/${+d.slice(8)} (${WD[parseD(d).getDay()]})</th><th class="r num">${money(ts.reduce((a, t) => a + t.amount, 0))}</th></tr>
      ${ts.map(t => `<tr class="lr" data-id="${esc(t.id)}"><td></td><td>${esc(catLabel(t))}${t.kind === 'fixed' ? ' <span class="tag">고정</span>' : t.kind === 'special' ? ` <span class="tag sp">${esc(tripOf(t))}</span>` : ''}</td><td class="muted">${esc(t.memo || '')}</td><td class="r num">${money(t.amount)}</td></tr>`).join('')}`).join('')}</table>
      ${days.length > 7 ? `<button class="link" id="moreDays" style="margin-top:8px">${S.homeAll ? '접기' : `나머지 ${days.length - 7}일 더 보기`}</button>` : ''}` : '<div class="empty">이 달 지출 기록이 없어요</div>';
  view.innerHTML = `<div class="home3">${big}
    <div class="w2">${where('생활비 · 어디에 썼나', byCat('expense'), s.expense, 'var(--accent)')}${where('고정비', byCat('fixed'), s.fixed, '#8b8f97')}</div>
    ${s.special ? (() => { const o = {}; for (const t of list) if (t.kind === 'special') o[tripOf(t)] = (o[tripOf(t)] || 0) + t.amount;
      return `<div class="card wcard"><div class="wh"><b>특별 지출 <span class="small">생활비 통계엔 안 들어가요</span></b><b class="num">${money(s.special)}</b></div>
        ${Object.entries(o).sort((a, b) => b[1] - a[1]).map(([n, v]) => `<button class="wrow trow" data-trip="${esc(n)}"><span class="wn">${esc(n)}</span><span class="wb"><i style="width:${v / s.special * 100}%;background:#c08a3e"></i></span><span class="wv num">${money(v)}</span><span class="wp small">내역</span></button>`).join('')}</div>`; })() : ''}
    <div class="card"><div class="wh"><b>${+m.slice(5)}월 쓴 목록</b><span class="small">눌러서 수정</span></div>${listHTML}</div></div>`;
  view.querySelectorAll('tr.lr').forEach(r => r.onclick = () => openSheet(S.tx.find(t => t.id === r.dataset.id)));
  view.querySelectorAll('[data-trip]').forEach(b => b.onclick = () => tripDetail(b.dataset.trip));
  $('#moreDays') && ($('#moreDays').onclick = () => { S.homeAll = !S.homeAll; renderHome(); });
  $('#freeTile') && ($('#freeTile').onclick = () => alertBox(freeExplain(free)));
}

/* ───── 페이스 · 실제 여유 돈 ───── */
/* ───── 특별 지출 (여행 등) ───── */
const SPECIAL_EXTRA = ['Flights', 'Accommodation', 'Activities', 'Shopping'];
const tripOf = t => t.trip || '기타 특별 지출';
const lastTrip = () => S.tx.filter(t => t.kind === 'special' && t.trip).sort((a, b) => (b.ts || 0) - (a.ts || 0))[0]?.trip || '';
const tripNames = () => [...new Set(S.tx.filter(t => t.kind === 'special' && t.trip).sort((a, b) => b.date.localeCompare(a.date)).map(t => t.trip))];
/** 여러 지출을 한 번에 특별 지출로 옮기기 (기간으로 고르고 하나씩 빼기 가능) */
function moveToSpecialDialog() {
  const today = todayStr(), m0 = S.month + '-01', m1 = S.month + '-' + pad(daysInMonth(S.month));
  alertBox(`<h3>여행 지출 한 번에 옮기기</h3><p class="small" style="margin-bottom:10px">기간을 고르면 그동안의 생활비 지출이 나와요. 여행이 아닌 건 체크를 빼고 옮기면 돼요. 고정비는 그대로 둬요.</p>
    <div class="form-grid"><label>시작<input type="date" id="mvA" value="${m0 > today ? today : m0}"></label><label>끝<input type="date" id="mvB" value="${m1 > today ? today : m1}"></label>
    <label style="grid-column:1/-1">여행 이름<input id="mvN" list="tripList" value="${esc(lastTrip())}" placeholder="예: 12월 멜버른 여행"><datalist id="tripList">${tripNames().map(n => `<option value="${esc(n)}">`).join('')}</datalist></label></div>
    <div id="mvList" class="mvlist"></div>
    <div class="btns" style="margin-top:12px;justify-content:flex-end"><button class="ghost" id="mvX">닫기</button><button class="primary" id="mvGo">옮기기</button></div>`);
  const box = $('#infoBox'); box.querySelector('.sheet-actions')?.remove();
  const pick = () => S.tx.filter(t => t.kind === 'expense' && t.date >= $('#mvA').value && t.date <= $('#mvB').value).sort((a, b) => a.date.localeCompare(b.date));
  const draw = () => { const xs = pick();
    $('#mvList').innerHTML = xs.length ? `<label class="mvall"><input type="checkbox" id="mvAll" checked><span>전체 ${xs.length}건 · 고른 금액 <b class="num" id="mvSum"></b></span></label>` + xs.map(t => `<label class="mvr"><input type="checkbox" data-mv="${esc(t.id)}" checked><span class="num">${+t.date.slice(5, 7)}/${+t.date.slice(8)}</span><span>${esc(t.cat)}${t.memo ? ` <span class="small">${esc(t.memo)}</span>` : ''}</span><b class="num">${money(t.amount)}</b></label>`).join('') : '<p class="small">이 기간에 생활비 지출이 없어요</p>';
    const sum = () => { const ids = [...box.querySelectorAll('[data-mv]:checked')].map(c => c.dataset.mv); $('#mvSum') && ($('#mvSum').textContent = money(xs.filter(t => ids.includes(t.id)).reduce((a, t) => a + t.amount, 0))); };
    $('#mvAll') && ($('#mvAll').onchange = e => { box.querySelectorAll('[data-mv]').forEach(c => c.checked = e.target.checked); sum(); });
    box.querySelectorAll('[data-mv]').forEach(c => c.onchange = sum); sum(); };
  $('#mvA').onchange = draw; $('#mvB').onchange = draw; draw();
  $('#mvX').onclick = () => box.hidden = true;
  $('#mvGo').onclick = async () => {
    const ids = [...box.querySelectorAll('[data-mv]:checked')].map(c => c.dataset.mv), name = $('#mvN').value.trim();
    if (!ids.length) return toast('옮길 지출을 골라 주세요');
    if (!name) return toast('여행 이름을 넣어 주세요');
    const olds = S.tx.filter(t => ids.includes(t.id)).map(t => structuredClone(t));
    box.hidden = true;
    await store.saveMany(olds.map(t => ({ ...t, kind: 'special', trip: name })));
    undoable(`${olds.length}건을 '${name}' 특별 지출로 옮김 · ${money(olds.reduce((a, t) => a + t.amount, 0))}`, () => store.saveMany(olds));
  };
}
const varIn = (a, b) => S.tx.reduce((x, t) => x + (t.kind === 'expense' && t.date >= a && t.date <= b ? t.amount : 0), 0);
const addDays = (d, k) => { const x = parseD(d); x.setDate(x.getDate() + k); return dstr(x); };
const firstDate = () => S.tx.reduce((a, t) => t.date < a ? t.date : a, '9999');
function weekPace() {
  const today = todayStr(), dow = (parseD(today).getDay() + 6) % 7, start = addDays(today, -dow), k = dow + 1, fd = firstDate();
  const weeks = [];
  for (let i = 1; i <= 8; i++) { const ws = addDays(start, -7 * i); if (ws >= fd) weeks.push(ws); }
  const n = weeks.length;
  return { start, k, cur: varIn(start, today), n,
    avgTo: n ? weeks.reduce((a, ws) => a + varIn(ws, addDays(ws, k - 1)), 0) / n : null,
    avgFull: n ? weeks.reduce((a, ws) => a + varIn(ws, addDays(ws, 6)), 0) / n : null };
}
function monthPace() {
  const today = todayStr(), m = ym(today), d = parseD(today).getDate(), fd = firstDate();
  const ms = [1, 2, 3].map(i => addMonths(m, -i)).filter(x => x + '-01' >= fd);
  const n = ms.length;
  return { cur: varIn(m + '-01', today), n,
    avgTo: n ? ms.reduce((a, x) => a + varIn(x + '-01', x + '-' + pad(Math.min(d, daysInMonth(x)))), 0) / n : null,
    avgFull: n ? ms.reduce((a, x) => a + varIn(x + '-01', x + '-31'), 0) / n : null };
}
function paceRow(title, sub, cur, avgTo, avgFull, n, unit) {
  if (avgTo === null) return `<div class="pace"><div class="pace-top"><b>${title}</b><span class="num big2">${money(cur)}</span></div><div class="small">비교할 과거 기록이 아직 없어요</div></div>`;
  const diff = cur - avgTo, scale = Math.max(cur, avgFull, 1), cls = diff > avgTo * 0.1 + 5 ? 'hi' : diff < -(avgTo * 0.1 + 5) ? 'lo' : 'eq';
  const word = cls === 'hi' ? `평소보다 ${money0(diff)} 많이 씀` : cls === 'lo' ? `평소보다 ${money0(-diff)} 덜 씀` : '평소와 비슷';
  return `<div class="pace ${cls}"><div class="pace-top"><span><b>${title}</b> <span class="small">${sub}</span></span><span class="num big2">${money(cur)}</span></div>
    <div class="pbar"><i style="width:${cur / scale * 100}%"></i><s style="left:${avgTo / scale * 100}%" title="평소 이맘때"></s><u style="left:${Math.min(avgFull / scale, 1) * 100}%" title="평소 한 ${unit} 전체"></u></div>
    <div class="pace-bot"><span class="verdict">${word}</span><span class="small">평소 이맘때 ${money0(avgTo)} · 한 ${unit} 평균 ${money0(avgFull)} (최근 ${n}${unit === '주' ? '주' : '개월'})</span></div></div>`;
}
/** 지금 잔고 − (다음 페이일 전 / 페이일 미설정 시 이번 달 말까지) 나갈 반복 고정비 */
function freeMoney() {
  const today = todayStr(), m = ym(today), ms = sums(monthTx(m)), bal = r2(openingOf(m) + ms.income - ms.spend); // = 이번 달 Budget
  const pays = getJobs().map(j => payDate(j, 1, addDays(today, 1))).filter(Boolean).sort();
  const until = pays[0] ? addDays(pays[0], -1) : ym(today) + '-' + pad(daysInMonth(ym(today)));
  const items = [];
  for (const r of S.settings.recurring || []) { let d = r.next, g = 0; while (d && d <= until && g++ < 60) { if (d > today) items.push({ d, cat: r.cat, amount: r.amount }); d = nextDate(r, d); } }
  items.sort((a, b) => a.d.localeCompare(b.d));
  const fixed = r2(items.reduce((a, x) => a + x.amount, 0));
  return { bal, fixed, value: r2(bal - fixed), items, payday: pays[0] || null, until,
    untilLabel: pays[0] ? `${+pays[0].slice(5, 7)}/${+pays[0].slice(8)} 페이일 전` : '이번 달 남은' };
}
function freeExplain(f) {
  const s = S.settings;
  return `<h3>실제 여유 돈 = ${money(f.value)}</h3>
    <div class="calc"><span class="k">Budget (월초 + 수입 − 지출)</span><span class="v num">${money(f.bal)}</span>
    ${f.items.map(x => `<span class="k">− ${+x.d.slice(5, 7)}/${+x.d.slice(8)} ${esc(x.cat)}</span><span class="v num">−${money(x.amount)}</span>`).join('')}
    <span class="k tot">여유 돈</span><span class="v tot num">${money(f.value)}</span></div>
    <p class="p"><b>Budget</b>은 엑셀과 같은 방식이에요: 이번 달 월초 금액 + 이번 달 수입 − 이번 달 지출. 월초 금액은 ${s.startDate} 시작 잔고 ${money(s.startBalance)}부터 매달 이월된 값이에요. 실제 은행 잔고와 다르면 설정의 잔고 기준점을 맞춰 주세요.</p>
    <p class="p"><b>실제 여유 돈</b>은 Budget에서 아직 안 나갔지만 곧 나갈 반복 고정비를 뺀 값이에요.</p>
    <p class="p">${f.payday ? `다음 페이일 ${f.payday} 전날까지 자동 등록될 반복 고정비를 뺐어요.` : '직장 페이일이 설정되지 않아 이번 달 말까지 나갈 반복 고정비를 뺐어요. 설정 → 직장에서 페이 주기를 넣으면 다음 페이일 기준으로 바뀌어요.'} 반복 고정비로 등록하지 않은 지출(전기·가스 등)은 포함되지 않아요.</p>`;
}
/** 여행 하나의 전체 내역 (모든 달) */
function tripDetail(name) {
  const ts = S.tx.filter(t => t.kind === 'special' && tripOf(t) === name).sort((a, b) => a.date.localeCompare(b.date));
  const tot = ts.reduce((a, t) => a + t.amount, 0), by = {}; ts.forEach(t => by[t.cat] = (by[t.cat] || 0) + t.amount);
  alertBox(`<h3>${esc(name)} · ${money(tot)}</h3><p class="small" style="margin-bottom:8px">${ts.length ? `${+ts[0].date.slice(5, 7)}/${+ts[0].date.slice(8)} ~ ${+ts.at(-1).date.slice(5, 7)}/${+ts.at(-1).date.slice(8)} · ${ts.length}건 · ` : ''}${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([c, v]) => `${esc(c)} ${money(v)}`).join(' · ')}</p>
    <div class="pop-list">${ts.map(t => itemHTML(t).replace('<b>', `<b>${+t.date.slice(5, 7)}/${+t.date.slice(8)} · `)).join('')}</div>`);
  const box = $('#infoBox'); box.querySelectorAll('[data-id]').forEach(b => b.onclick = () => { box.hidden = true; openSheet(S.tx.find(t => t.id === b.dataset.id)); });
}
function alertBox(html) {
  let d = $('#infoBox');
  if (!d) { d = document.createElement('div'); d.id = 'infoBox'; d.className = 'sheet'; document.body.appendChild(d); }
  d.innerHTML = `<div class="sheet-bg"></div><div class="sheet-card">${html}<div class="sheet-actions"><button class="primary">확인</button></div></div>`;
  d.hidden = false; d.querySelectorAll('.sheet-bg,.primary').forEach(x => x.onclick = () => d.hidden = true);
}

/* 월간 리포트: 계산 가능한 사실만 */
function reportHTML(m) {
  const today = todayStr(), curM = ym(today);
  if (m > curM) return '';
  const list = monthTx(m), exp = list.filter(t => t.kind === 'expense');
  const days = m === curM ? parseD(today).getDate() : daysInMonth(m);
  const spentDays = new Set(exp.filter(t => t.amount > 0).map(t => t.date));
  const noSpend = Array.from({ length: days }, (_, i) => m + '-' + pad(i + 1)).filter(d => !spentDays.has(d)).length;
  const s = sums(list), varSum = s.expense;
  const big = exp.slice().sort((a, b) => b.amount - a.amount)[0];
  const pm = addMonths(m, -1), cut = m === curM ? pm + '-' + pad(Math.min(days, daysInMonth(pm))) : pm + '-31';
  const ps = sums(monthTx(pm).filter(t => t.date <= cut && t.kind === 'expense'));
  const diffs = S.settings.categories.map(c => [c, (s.byCat[c] || 0) - (ps.byCat[c] || 0)]).filter(([, d]) => Math.abs(d) >= 1).sort((a, b) => b[1] - a[1]);
  const up = diffs[0]?.[1] > 0 ? diffs[0] : null, down = diffs.at(-1)?.[1] < 0 ? diffs.at(-1) : null;
  const top = S.settings.categories.map(c => [c, s.byCat[c] || 0]).sort((a, b) => b[1] - a[1])[0];
  const tiles = [
    ['하루 평균 생활비', money(varSum / days), `${days}일 기준`],
    ['무지출일', `${noSpend}일`, `${days}일 중 생활비 0원인 날`],
    ['가장 많이 쓴 항목', top && top[1] ? esc(top[0]) : '—', top && top[1] ? `${money(top[1])} · 생활비의 ${Math.round(top[1] / varSum * 100)}%` : ''],
    ['가장 큰 한 건', big ? money(big.amount) : '—', big ? `${+big.date.slice(5, 7)}/${+big.date.slice(8)} ${esc(big.cat)}${big.memo ? ' · ' + esc(big.memo) : ''}` : ''],
    ['지난달보다 늘어난 항목', up ? esc(up[0]) : '없음', up ? `+${money(up[1])}` : ''],
    ['지난달보다 줄어든 항목', down ? esc(down[0]) : '없음', down ? `−${money(-down[1])}` : ''],
  ];
  return `<div class="card a-report"><div class="h2">${+m.slice(5)}월 리포트 <span class="label">${m === curM ? '오늘까지 기준 · 비교는 지난달 같은 날짜까지' : '지난달 전체와 비교'}</span></div>
    <div class="tiles">${tiles.map(([k, v, sub]) => `<div class="tile"><div class="label">${k}</div><div class="tv num">${v}</div><div class="small">${sub || '&nbsp;'}</div></div>`).join('')}</div></div>`;
}

/* desktop table */
function tableHTML(list, showDate = true) {
  return `<table class="tbl"><thead><tr>${showDate ? '<th>날짜</th>' : ''}<th>카테고리</th><th>메모</th><th>구분</th><th class="r">금액</th></tr></thead><tbody>${list.map(t => {
    const inc = t.kind === 'income';
    return `<tr class="item-row" data-id="${esc(t.id)}">${showDate ? `<td class="num muted">${+t.date.slice(5, 7)}/${+t.date.slice(8)} (${WD[parseD(t.date).getDay()]})</td>` : ''}
      <td><span class="dot" style="background:${inc ? 'var(--good)' : colorOf(t.cat)}"></span>${esc(catLabel(t))}</td>
      <td class="muted">${esc([t.memo, t.expr ? t.expr : '', t.pay ? `${t.pay.ord + t.pay.sat + t.pay.sun + t.pay.ot}시간` : ''].filter(Boolean).join(' · '))}</td>
      <td><span class="tag">${inc ? (t.src || '수입') : t.kind === 'fixed' ? (t.auto ? '고정·자동' : '고정비') : t.kind === 'special' ? '특별 · ' + esc(tripOf(t)) : '지출'}</span></td>
      <td class="r num ${inc ? 'pos' : ''}"><b>${inc ? '+' : ''}${money(t.amount)}</b></td></tr>`;
  }).join('')}</tbody></table>`;
}

/* desktop quick-add bar */
const QK = { kind: 'expense', cat: null, date: null };
function quickHTML() {
  const cats = catsFor(QK.kind); if (!cats.includes(QK.cat)) QK.cat = cats[0];
  const d = QK.date && ym(QK.date) === S.month ? QK.date : (S.month === ym(todayStr()) ? todayStr() : S.month + '-01');
  return `<form class="card quick a-quick" id="quick" autocomplete="off">
    <div class="seg small-seg">${[['expense', '지출'], ['fixed', '고정비'], ['special', '특별'], ['income', '수입']].map(([k, n]) => `<button type="button" data-qk="${k}" class="${QK.kind === k ? 'on' : ''}">${n}</button>`).join('')}</div>
    <div class="q-amt"><span>$</span><input id="qAmt" placeholder="금액 (12.3+4.5 가능)"><em id="qSum"></em></div>
    <select id="qCat">${cats.map(c => `<option ${c === QK.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    <input id="qDate" type="date" value="${d}">
    ${QK.kind === 'special' ? `<input id="qMemo" list="qTrips" placeholder="여행 이름" value="${esc(lastTrip())}"><datalist id="qTrips">${tripNames().map(n => `<option value="${esc(n)}">`).join('')}</datalist>` : '<input id="qMemo" placeholder="메모 (선택)">'}
    <button class="primary" type="submit">추가 <kbd>Enter</kbd></button>
    ${QK.kind === 'expense' ? favHTML() : ''}
  </form>`;
}
function bindQuick() {
  const f = $('#quick'); if (!f) return;
  f.querySelectorAll('[data-qk]').forEach(b => b.onclick = () => { QK.kind = b.dataset.qk; QK.cat = null; render(); $('#qAmt')?.focus(); });
  $('#qAmt').oninput = () => { const v = $('#qAmt').value, x = evalAmt(v); $('#qSum').textContent = /[+-]/.test(v.replace(/^-/, '')) ? (x === null ? '?' : '= ' + money(x)) : ''; };
  $('#qCat').onchange = () => QK.cat = $('#qCat').value;
  f.querySelectorAll('[data-fav]').forEach(b => b.onclick = () => addFav(b, $('#qDate').value));
  $('#qDate').onchange = () => QK.date = $('#qDate').value;
  f.onsubmit = async e => {
    e.preventDefault();
    const raw = $('#qAmt').value, amt = evalAmt(raw);
    if (amt === null || amt === 0) { toast('금액을 확인해 주세요'); return $('#qAmt').focus(); }
    const date = $('#qDate').value || todayStr(), cat = $('#qCat').value, memo = $('#qMemo').value.trim();
    QK.date = date; QK.cat = cat;
    const t = { id: uid(), ts: Date.now(), date, kind: QK.kind, amount: amt, memo };
    if (/\+|.-/.test(raw.replace(/\s/g, ''))) t.expr = raw.replace(/\s/g, '');
    if (QK.kind === 'income') { t.src = cat; t.cat = cat === 'KR' ? 'KR 송금' : 'AU 수입'; } else t.cat = cat;
    if (QK.kind === 'special') { t.trip = memo || '기타 특별 지출'; t.memo = ''; }
    document.activeElement?.blur();
    await store.saveTx(t);
    render();
    undoable(`저장됨 · ${t.cat} ${money(amt)}`, () => store.deleteTx(t.id));
    setTimeout(() => $('#qAmt')?.focus(), 30);
  };
}

function itemHTML(t) {
  const isInc = t.kind === 'income';
  const sub = [t.memo, t.kind === 'fixed' ? '고정비' : '', t.kind === 'special' ? '특별 · ' + tripOf(t) : '', t.auto ? '자동' : '', t.pay ? `${t.pay.ord + t.pay.sat + t.pay.sun + t.pay.ot}시간` : ''].filter(Boolean).join(' · ');
  return `<button class="item" data-id="${esc(t.id)}"><span class="dot" style="background:${isInc ? 'var(--good)' : colorOf(t.cat)}"></span>
    <span class="c"><b>${esc(catLabel(t))}</b>${isInc && t.src ? `<span class="tag" style="display:inline">${esc(t.src)}</span>` : ''}${sub ? `<span>${esc(sub)}</span>` : ''}</span>
    <span class="a num ${isInc ? 'pos' : ''}">${isInc ? '+' : ''}${money(t.amount)}</span></button>`;
}
function bindItems() { view.querySelectorAll('[data-id]').forEach(b => b.onclick = () => openSheet(S.tx.find(t => t.id === b.dataset.id))); }

function calHTML(m, list) {
  const dim = daysInMonth(m), first = parseD(m + '-01').getDay(), today = todayStr();
  const by = {}; for (const t of list) { const o = by[t.date] ||= { v: 0, f: 0, i: 0 }; if (t.kind === 'expense') o.v += t.amount; else if (t.kind === 'fixed') o.f += t.amount; else if (t.kind === 'income') o.i += t.amount; }
  const max = Math.max(1, ...Object.values(by).map(o => o.v));
  const cells = [];
  for (let i = 0; i < first; i++) cells.push('<span class="cd empty-cd"></span>');
  for (let d = 1; d <= dim; d++) {
    const ds = m + '-' + pad(d), o = by[ds], v = o?.v || 0, lvl = v ? Math.max(.12, v / max) : 0;
    cells.push(`<button class="cd ${ds === S.selDay ? 'sel' : ''} ${ds === today ? 'today' : ''} ${ds > today ? 'future' : ''}" data-day="${ds}" style="--lvl:${Math.round(lvl * 55)}%">
      <span class="dn">${d}</span>${v ? `<span class="dv num">${money0(v)}</span>` : ''}<span class="dots">${o?.f ? '<i class="df" title="고정비"></i>' : ''}${o?.i ? '<i class="di" title="수입"></i>' : ''}</span></button>`);
  }
  return `<div class="card cal"><div class="cal-h">${WD.map(w => `<span>${w}</span>`).join('')}</div><div class="cal-g">${cells.join('')}</div>
    <div class="legend"><span>칸 색이 진할수록 생활비가 많은 날</span><span><i class="df"></i>고정비</span><span><i class="di"></i>수입</span></div></div>`;
}

/* ───── 월간표 (엑셀처럼 날짜 × 카테고리, 단순) ───── */
function renderSheet() {
  const m = S.month, today = todayStr(), dim = daysInMonth(m), list = monthTx(m), set = S.settings;
  const vcols = [...set.categories, ...new Set(list.filter(t => t.kind === 'expense' && !set.categories.includes(t.cat)).map(t => t.cat))];
  const fcols = [...set.fixedCats, ...new Set(list.filter(t => t.kind === 'fixed' && !set.fixedCats.includes(t.cat)).map(t => t.cat))];
  const cell = {};
  for (const t of list) if (t.kind !== 'income') { const k = t.date + '|' + t.kind + '|' + t.cat; cell[k] = (cell[k] || 0) + t.amount; }
  const get = (d, kind, c) => cell[d + '|' + kind + '|' + c] || 0;
  const f2 = v => v ? v.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
  const days = Array.from({ length: dim }, (_, i) => m + '-' + pad(i + 1));
  const s = sums(list), opening = openingOf(m), budget = r2(opening + s.income - s.spend), saving = s.income - s.spend;
  const pct = (a, b) => { if (!b) return '—'; const x = Math.round(a / b * 100); return (x < 0 ? '−' : '') + Math.abs(x) + '%'; };
  const tot = c => list.filter(t => t.kind === 'expense' && t.cat === c).reduce((a, t) => a + t.amount, 0);
  const ftot = c => list.filter(t => t.kind === 'fixed' && t.cat === c).reduce((a, t) => a + t.amount, 0);
  const spDay = d => list.filter(t => t.kind === 'special' && t.date === d).reduce((a, t) => a + t.amount, 0), hasSp = s.special > 0;
  const rows = days.map(d => { const dt = parseD(d), dow = dt.getDay(), v = vcols.reduce((a, c) => a + get(d, 'expense', c), 0), f = fcols.reduce((a, c) => a + get(d, 'fixed', c), 0);
    return `<tr class="${d === today ? 'today' : ''} ${dow === 0 || dow === 6 ? 'we' : ''}"><th class="dcol">${dt.getDate()} <span>${WD[dow]}</span></th>
      ${vcols.map(c => `<td class="c" data-cell="${d}|expense|${esc(c)}">${f2(get(d, 'expense', c))}</td>`).join('')}<td class="sum">${f2(v)}</td>
      <td class="gap"></td>${fcols.map(c => `<td class="c" data-cell="${d}|fixed|${esc(c)}">${f2(get(d, 'fixed', c))}</td>`).join('')}<td class="sum">${f2(f)}</td>
      ${hasSp ? `<td class="gap"></td><td class="c spc" data-sp="${d}">${f2(spDay(d))}</td>` : ''}</tr>`; }).join('');
  const strip = [['월초', opening], ['수입', s.income], ['생활비', s.expense], ['고정비', s.fixed], ...(s.special ? [['특별', s.special]] : []), [`저축 (${pct(saving, s.income)})`, saving], ['Budget', budget]];
  // 접어 두는 통계
  const pm = addMonths(m, -1), plist = monthTx(pm), isCur = m === ym(today), dEl = isCur ? parseD(today).getDate() : dim;
  const cut = isCur ? pm + '-' + pad(Math.min(dEl, daysInMonth(pm))) : pm + '-31';
  const prevC = c => plist.filter(t => t.kind === 'expense' && t.cat === c && t.date <= cut).reduce((a, t) => a + t.amount, 0);
  const cntC = c => list.filter(t => t.kind === 'expense' && t.cat === c).length;
  const statRows = vcols.filter(c => tot(c) || prevC(c)).map(c => { const v = tot(c), p = prevC(c), n = cntC(c), d = v - p;
    return `<tr><th>${esc(c)}</th><td>${money(v)}</td><td>${n ? n + '회' : ''}</td><td>${n ? money(v / n) : ''}</td><td>${money(p)}</td><td class="${d > 0.005 ? 'neg' : d < -0.005 ? 'pos' : ''}">${Math.abs(d) < 0.005 ? '' : (d > 0 ? '+' : '−') + money(Math.abs(d)).replace('−', '')}</td></tr>`; }).join('');
  const months = Array.from({ length: 6 }, (_, i) => addMonths(m, i - 5)).filter(x => monthTx(x).length);
  const mRows = months.map(x => { const o = sums(monthTx(x)), sv = o.income - o.spend;
    return `<tr class="${x === m ? 'cur' : ''}"><th>${+x.slice(5)}월</th><td>${money(o.income)}</td><td>${money(o.expense)}</td><td>${money(o.fixed)}</td><td>${o.special ? money(o.special) : ''}</td><td class="${sv < 0 ? 'neg' : ''}">${money(sv)} (${pct(sv, o.income)})</td></tr>`; }).join('');
  view.innerHTML = `<div class="sheet3">
    <div class="strip ${strip.length === 7 ? 's7' : ''}">${strip.map(([k, v], i) => `<div class="${i === strip.length - 1 ? 'hl' : ''}"><span>${k}</span><b class="num ${v < 0 ? 'neg' : ''}">${money(v)}</b></div>`).join('')}</div>
    <div class="card tbl-card"><div class="xls-scroll"><table class="xls x3">
      <thead><tr><th class="dcol">날짜</th>${vcols.map(c => `<th>${esc(c)}</th>`).join('')}<th class="sum">생활비</th><th class="gap"></th>${fcols.map(c => `<th>${esc(c)}</th>`).join('')}<th class="sum">고정비</th>${hasSp ? '<th class="gap"></th><th class="sum">특별</th>' : ''}</tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><th class="dcol">합계</th>${vcols.map(c => `<td>${f2(tot(c))}</td>`).join('')}<td class="sum">${f2(s.expense)}</td><td class="gap"></td>${fcols.map(c => `<td>${f2(ftot(c))}</td>`).join('')}<td class="sum">${f2(s.fixed)}</td>${hasSp ? `<td class="gap"></td><td class="sum">${f2(s.special)}</td>` : ''}</tr></tfoot>
    </table></div></div>
    <details class="card more" ${S.statsOpen ? 'open' : ''}><summary>통계 더 보기</summary>
      <div class="more2"><div><div class="mh">생활비 카테고리 (${isCur ? `지난달 1~${dEl}일과 비교` : '지난달과 비교'})</div>
        <table class="plain st"><thead><tr><th></th><th>이번 달</th><th>횟수</th><th>1회 평균</th><th>지난달</th><th>차이</th></tr></thead><tbody>${statRows}</tbody></table></div>
      <div><div class="mh">월별</div><table class="plain st"><thead><tr><th></th><th>수입</th><th>생활비</th><th>고정비</th><th>특별</th><th>저축</th></tr></thead><tbody>${mRows}</tbody></table></div></div>
    </details></div>`;
  view.querySelector('details.more').ontoggle = e => S.statsOpen = e.target.open;
  view.querySelectorAll('[data-cell]').forEach(td => td.onclick = () => {
    const [d, kind, cat] = td.dataset.cell.split('|');
    const items = S.tx.filter(t => t.date === d && t.kind === kind && t.cat === cat);
    if (!items.length) return openSheet(null, { date: d, kind, cat });
    if (items.length === 1) return openSheet(items[0]);
    alertBox(`<h3>${+d.slice(5, 7)}/${+d.slice(8)} (${WD[parseD(d).getDay()]}) · ${esc(cat)}</h3><div class="pop-list">${items.map(itemHTML).join('')}</div>
      <div class="small" style="margin-top:6px">합계 ${money(items.reduce((a, t) => a + t.amount, 0))} · 눌러서 수정</div>
      <button class="outline btn" id="cellAdd" style="margin-top:10px">+ 추가</button>`);
    const box = $('#infoBox');
    box.querySelectorAll('[data-id]').forEach(b => b.onclick = () => { box.hidden = true; openSheet(S.tx.find(t => t.id === b.dataset.id)); });
    $('#cellAdd').onclick = () => { box.hidden = true; openSheet(null, { date: d, kind, cat }); };
  });
  view.querySelectorAll('[data-sp]').forEach(td => td.onclick = () => { const d = td.dataset.sp, items = S.tx.filter(t => t.kind === 'special' && t.date === d);
    if (!items.length) return openSheet(null, { date: d, kind: 'special' }); if (items.length === 1) return openSheet(items[0]);
    alertBox(`<h3>${+d.slice(5, 7)}/${+d.slice(8)} · 특별 지출</h3><div class="pop-list">${items.map(itemHTML).join('')}</div>`);
    const box = $('#infoBox'); box.querySelectorAll('[data-id]').forEach(b => b.onclick = () => { box.hidden = true; openSheet(S.tx.find(t => t.id === b.dataset.id)); }); });
  const tr = view.querySelector('tr.today'); if (tr) { const sc = view.querySelector('.xls-scroll'); sc.scrollTop = Math.max(0, tr.offsetTop - sc.clientHeight / 2); }
}

function renderList() {
  const list = monthTx(S.month);
  const cats = ['all', 'income', 'fixed', ...(list.some(t => t.kind === 'special') ? ['special'] : []), ...S.settings.categories];
  const f = S.listFilter, q = (S.q || '').toLowerCase(), cal = S.listView === 'cal';
  if (S.selDay && ym(S.selDay) !== S.month) S.selDay = null;
  const filtered = list.filter(t => f === 'all' || (f === 'income' ? t.kind === 'income' : f === 'fixed' ? t.kind === 'fixed' : f === 'special' ? t.kind === 'special' : t.cat === f && t.kind === 'expense'))
    .filter(t => !q || (t.cat + ' ' + catLabel(t) + ' ' + (t.trip || '') + ' ' + (t.memo || '') + ' ' + t.amount).toLowerCase().includes(q))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.ts || 0) - (a.ts || 0));
  const shown = cal && S.selDay ? filtered.filter(t => t.date === S.selDay) : filtered;
  const total = shown.reduce((a, t) => a + (t.kind === 'income' ? 0 : t.amount), 0);
  const inc = shown.reduce((a, t) => a + (t.kind === 'income' ? t.amount : 0), 0);
  const toggle = `<div class="seg view-seg"><button data-lv="list" class="${cal ? '' : 'on'}">목록</button><button data-lv="cal" class="${cal ? 'on' : ''}">달력</button></div>`;
  const filters = `<div class="filters">${cats.map(c => `<button class="chip ${f === c ? 'on' : ''}" data-f="${esc(c)}">${{ all: '전체', income: '수입', fixed: '고정비', special: '특별' }[c] || esc(c)}</button>`).join('')}</div>`;
  const summary = `${cal && S.selDay ? `<b>${+S.selDay.slice(5, 7)}/${+S.selDay.slice(8)} (${WD[parseD(S.selDay).getDay()]})</b> <button class="link" id="clrDay">전체 보기</button> · ` : ''}${shown.length}건 · 지출 ${money(total)}${inc ? ` · 수입 ${money(inc)}` : ''}`;
  const mvBtn = ` · <button class="link" id="mvSp">여행 지출 한 번에 옮기기</button>`;
  const calBlock = cal ? calHTML(S.month, filtered) : '';
  if (wide()) {
    view.innerHTML = `${quickHTML()}<div class="list-head">${toggle}${filters}<input id="q" class="search" placeholder="검색 (메모·카테고리·금액)" value="${esc(S.q || '')}"></div>
      ${calBlock}<div class="small" style="margin:0 2px 8px">${summary}${mvBtn}</div>
      <div class="card" style="padding:4px 8px">${shown.length ? tableHTML(shown) : '<div class="empty">기록이 없어요</div>'}</div>`;
    $('#q').oninput = e => { S.q = e.target.value; const pos = e.target.selectionStart; renderList(); const i = $('#q'); i.focus(); i.setSelectionRange(pos, pos); };
    bindQuick();
  } else {
    const byDay = {}; shown.forEach(t => (byDay[t.date] ||= []).push(t));
    view.innerHTML = `<div class="list-head">${toggle}</div>${filters}${calBlock}<div class="small" style="margin:0 2px 6px">${summary}${mvBtn}</div>
    ${Object.keys(byDay).length ? Object.entries(byDay).map(([d, ts]) => {
      const sp = ts.filter(t => t.kind !== 'income').reduce((a, t) => a + t.amount, 0);
      return `<div class="day"><div class="day-h"><span>${+d.slice(8)}일 (${WD[parseD(d).getDay()]})</span><span class="num">${sp ? money(sp) : ''}</span></div><div class="card" style="padding:4px 12px">${ts.map(itemHTML).join('')}</div></div>`;
    }).join('') : '<div class="empty">기록이 없어요</div>'}`;
  }
  view.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.listFilter = b.dataset.f; render(); });
  view.querySelectorAll('[data-lv]').forEach(b => b.onclick = () => { S.listView = b.dataset.lv; S.selDay = null; render(); });
  view.querySelectorAll('[data-day]').forEach(b => b.onclick = () => { S.selDay = S.selDay === b.dataset.day ? null : b.dataset.day; render(); });
  $('#clrDay') && ($('#clrDay').onclick = () => { S.selDay = null; render(); });
  $('#mvSp').onclick = moveToSpecialDialog;
  bindItems();
}

const JOB_DEFAULT = { rate: 30, satL: 1.25, sunL: 1.5, otL: 1.5, payg: 0, super: 0.12 };
function getJobs() {
  const s = S.settings;
  return s.jobs?.length ? s.jobs : [{ id: 'j1', name: '기본 직장', ...JOB_DEFAULT, ...(s.pay || {}) }];
}
function normalizeSettings(raw = {}) {
  const s = { ...structuredClone(DEFAULT_SETTINGS), ...raw };
  if (!raw.jobs?.length) s.jobs = raw.pay ? [{ id: 'j1', name: '기본 직장', ...JOB_DEFAULT, ...raw.pay }] : structuredClone(DEFAULT_SETTINGS.jobs);
  delete s.pay;
  return s;
}
const jobOf = t => t.pay?.jobId || 'j1';
/** 직장 이름은 설정의 현재 이름으로 (이름을 바꾸면 지난 기록에도 바로 반영) */
const catLabel = t => t.pay ? jobName(t) : t.cat;
const jobName = t => (S.settings.jobs || []).find(j => j.id === jobOf(t))?.name || t.pay?.job || t.cat;
const FREQ_N = { weekly: '매주', fortnightly: '2주마다', monthly: '매월' };
/** 페이일 계산: dir=+1 → 오늘 이후(오늘 포함) 다음 페이일, dir=-1 → 오늘 이전(오늘 포함) 최근 페이일 */
function payDate(j, dir = 1, from = todayStr()) {
  if (!j.freq) return null;
  const t = parseD(from);
  if (j.freq === 'monthly') {
    const at = (y, m) => new Date(y, m, Math.min(j.payDom || 1, new Date(y, m + 1, 0).getDate()));
    let d = at(t.getFullYear(), t.getMonth());
    if (dir > 0 && d < t) d = at(t.getFullYear(), t.getMonth() + 1);
    if (dir < 0 && d > t) d = at(t.getFullYear(), t.getMonth() - 1);
    return dstr(d);
  }
  if (j.freq === 'weekly') {
    const diff = ((j.payDow ?? 4) - t.getDay() + 7) % 7;
    const d = new Date(t); d.setDate(d.getDate() + (dir > 0 ? diff : (diff ? diff - 7 : 0))); return dstr(d);
  }
  if (!j.anchor) return null; // fortnightly
  const a = parseD(j.anchor), days = Math.round((t - a) / 864e5), k = dir > 0 ? Math.ceil(days / 14) : Math.floor(days / 14);
  const d = new Date(a); d.setDate(d.getDate() + k * 14); return dstr(d);
}
const dday = d => { const n = Math.round((parseD(d) - parseD(todayStr())) / 864e5); return n === 0 ? '오늘' : n > 0 ? `D-${n}` : `${-n}일 전`; };
const lastSlip = jobId => S.tx.filter(t => t.pay && jobOf(t) === jobId).sort((a, b) => b.date.localeCompare(a.date))[0];
const payDraft = { date: todayStr(), ord: '', sat: '', sun: '', ot: '', jobId: null };
/* ───── 한국 대출 상환 (원화) ───── */
const won = v => '₩' + Math.round(v).toLocaleString('ko-KR');
/* 한국 은행 휴무일 (한국천문연구원 월력 기준 공휴일·대체공휴일 + 임시공휴일 2026-06-03 + 노동절 은행 휴무) */
const KR_HOLIDAYS = new Set(['2026-01-01', '2026-02-16', '2026-02-17', '2026-02-18', '2026-03-01', '2026-03-02', '2026-05-01', '2026-05-05', '2026-05-24', '2026-05-25',
  '2026-06-03', '2026-06-06', '2026-08-15', '2026-08-17', '2026-09-24', '2026-09-25', '2026-09-26', '2026-10-03', '2026-10-05', '2026-10-09', '2026-12-25',
  '2027-01-01', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-03-01', '2027-05-01', '2027-05-03', '2027-05-05', '2027-05-13', '2027-06-06',
  '2027-07-17', '2027-07-19', '2027-08-15', '2027-08-16', '2027-09-14', '2027-09-15', '2027-09-16', '2027-10-03', '2027-10-04', '2027-10-09', '2027-10-11',
  '2027-12-25', '2027-12-27']);
const HOLIDAY_YEARS_KNOWN = 2027;
/** 주말·공휴일이면 다음 영업일로 */
function bizDay(d) { let x = parseD(d); for (let i = 0; i < 10; i++) { const s = dstr(x), w = x.getDay(); if (w !== 0 && w !== 6 && !KR_HOLIDAYS.has(s)) return s; x.setDate(x.getDate() + 1); } return dstr(x); }
/** 최근 납부 기록으로 예상 금액 범위 (이자에 따라 달라짐) */
function loanEst(l, beforeMonth) {
  const hist = S.tx.filter(t => t.kind === 'loan' && t.loanId === l.id && ym(t.date) < beforeMonth).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3).map(t => t.amount);
  if (!hist.length) return { est: l.variable ? 0 : (l.amount || 0), min: l.amount || 0, max: l.amount || 0, n: 0 };
  return { est: Math.max(...hist), min: Math.min(...hist), max: Math.max(...hist), n: hist.length };
}
const LOAN_ACCTS_DEFAULT = [{ name: '신한', transfer: true }, { name: '우리', transfer: true, note: '우리카드 대금 포함' }, { name: '카뱅', transfer: false, note: '누적 관리' }];
/** 이번 달 예정 날짜·금액을 직접 바꾼 값 */
function loanOverride(month, id) { const v = (S.settings.loanPlanned || {})[month + '|' + id]; if (v == null || v === 0) return null; return typeof v === 'number' ? { amount: v } : v; }
function loanPays(month) { return S.tx.filter(t => t.kind === 'loan' && ym(t.date) === month); }
/** 그 달의 대출별 상태: 기록이 있으면 실제, 없으면 예정 */
function loanPlan(month) {
  const loans = (S.settings.loans || []).filter(l => l.active !== false), pays = loanPays(month), dim = daysInMonth(month);
  const rows = loans.map(l => {
    const ps = pays.filter(p => p.loanId === l.id), paid = ps.reduce((a, p) => a + p.amount, 0);
    const e = loanEst(l, month), ov = loanOverride(month, l.id);
    if (l.variable && !ps.length && !ov) return null; // 카드 대금: 입력한 달에만
    return { l, ps, paid, done: ps.length > 0, ov, due: ov?.date || bizDay(month + '-' + pad(Math.min(l.day || 1, dim))),
      plan: ov?.amount ?? (l.variable ? 0 : e.est), range: e };
  }).filter(Boolean);
  // 항목에 없는 기록(삭제된 항목 등)도 표시
  const known = new Set(loans.map(l => l.id));
  pays.filter(p => !known.has(p.loanId)).forEach(p => rows.push({ l: { id: p.loanId, name: p.cat, account: p.account, day: +p.date.slice(8) }, ps: [p], paid: p.amount, done: true, due: p.date, plan: 0 }));
  return rows.sort((a, b) => (a.done ? a.ps[0].date : a.due).localeCompare(b.done ? b.ps[0].date : b.due) || a.l.name.localeCompare(b.l.name));
}
function acctTotals(rows, acct) {
  const r = rows.filter(x => x.l.account === acct);
  const paid = r.reduce((a, x) => a + x.paid, 0), left = r.filter(x => !x.done).reduce((a, x) => a + x.plan, 0);
  return { paid, left, total: paid + left, varPending: false };
}
function renderLoans() {
  const m = S.month, set = S.settings, accts = set.loanAccounts || LOAN_ACCTS_DEFAULT, today = todayStr(), curM = ym(today);
  if (!(set.loans || []).length) {
    view.innerHTML = `<div class="card loan-empty"><h3>한국 대출 상환</h3><p class="p">대출 항목이 아직 없어요. 바탕화면 data 폴더의 <b>hojun_loans.json</b>(엑셀 etc 시트 변환본)을 불러오거나, 아래에서 직접 추가하세요.</p>
      <div class="btns"><button class="primary" id="loanImp">엑셀 대출 기록 불러오기</button><button class="outline" id="loanAdd0">직접 추가</button></div>
      <input type="file" id="loanFile" accept=".json" hidden></div>`;
    bindLoanImport(); $('#loanAdd0').onclick = () => editLoan(); return;
  }
  const rows = loanPlan(m), nm = addMonths(m, 1), nrows = loanPlan(nm);
  const tAcc = accts.filter(a => a.transfer), oAcc = accts.filter(a => !a.transfer);
  const T = a => acctTotals(rows, a.name), N = a => acctTotals(nrows, a.name);
  const sumLeft = tAcc.reduce((s, a) => s + T(a).left, 0), sumTot = tAcc.reduce((s, a) => s + T(a).total, 0), sumNext = tAcc.reduce((s, a) => s + N(a).total, 0);
  const isPast = m < curM, big = isPast ? sumTot : sumLeft;
  const head = `<div class="card lhead"><div class="lh-l"><div class="bl">${isPast ? `${+m.slice(5)}월 상환 합계` : `${+m.slice(5)}월 이체해 둘 돈`}</div><div class="lbig num">${won(big)}</div>
      <div class="lacc">${tAcc.map(a => `<span>${esc(a.name)} <b class="num">${won(isPast ? T(a).total : T(a).left)}</b></span>`).join('')}</div></div>
    <div class="lh-r"><div><span>이미 나감</span><b class="num">${won(sumTot - sumLeft)}</b></div><div><span>${+nm.slice(5)}월 예상</span><b class="num">${won(sumNext)}</b></div></div></div>`;
  // 마통 (잔액·한도)
  const mt = accts.find(a => a.balance != null);
  const mtRow = mt ? (() => { const nextInt = rows.filter(x => x.l.account === mt.name && !x.done).reduce((s, x) => s + x.plan, 0), left = (mt.limit || 0) - mt.balance;
    return `<button class="card mtline" id="mtEdit"><span><b>${esc(mt.name)} 마통</b> <span class="small">이자는 잔액에 더해짐 · 이체 불필요</span></span>
      <span class="num">사용 ${won(mt.balance)}${mt.limit ? ` · 남은 한도 <b class="${left - nextInt < 50000 ? 'neg' : ''}">${won(left)}</b>` : ''}</span><span class="small">${mt.balanceDate ? `${+mt.balanceDate.slice(5, 7)}/${+mt.balanceDate.slice(8)} 기준 · ` : ''}수정</span></button>`; })() : '';
  // 날짜별로 묶은 일정
  const groups = {}; rows.forEach(x => { const d = x.done ? x.ps[0].date : x.due; (groups[d] ||= []).push(x); });
  const sched = `<div class="card"><div class="wh"><b>${+m.slice(5)}월 일정</b><span class="small">휴일이면 다음 영업일 · 예정액은 최근 3개월 최고액</span></div>
    <div class="sgroups">${Object.keys(groups).sort().map(d => { const xs = groups[d], all = xs.every(x => x.done), some = xs.some(x => x.done), late = !all && d < today;
      const tot = xs.reduce((s, x) => s + (x.done ? x.paid : x.plan), 0), accs = [...new Set(xs.map(x => x.l.account))].join('·');
      return `<details class="sg ${all ? 'done' : late ? 'late' : ''}"><summary><span class="sd">${+d.slice(5, 7)}/${+d.slice(8)} <span>${WD[parseD(d).getDay()]}</span></span>
        <span class="sn"><b>${accs}</b> ${xs.length}건<span class="small"> ${xs.map(x => esc(x.l.name.replace(x.l.account + ' ', ''))).join(' ')}</span></span>
        <span class="sa num">${won(tot)}</span>
        ${all ? '<span class="sok">✓ 완료</span>' : `<button class="chip ${late ? 'on' : ''}" data-payg="${d}">확인</button>`}</summary>
        <div class="sitems">${xs.map(x => `<button class="si ${x.done ? 'done' : ''}" data-li="${esc(x.l.id)}"><span>${esc(x.l.name)}</span>
          <span class="num">${won(x.done ? x.paid : x.plan)}${!x.done && !x.ov && x.range && x.range.n > 1 && x.range.min !== x.range.max ? `<span class="small"> (최근 ${won(x.range.min)}~${won(x.range.max)})</span>` : ''}</span>
          <span class="st2">${x.done ? '✓ 빠져나감' : x.ov ? '예정 (수정함)' : '예정'} · 수정</span></button>`).join('')}</div></details>`; }).join('')}</div>
    ${(set.loans || []).some(l => l.variable && l.active !== false && !rows.some(x => x.l.id === l.id)) ? `<button class="link" id="addVar" style="margin-top:8px">+ 이번 달 카드 대금 추가</button>` : ''}
    <p class="small" style="margin-top:6px">날짜를 누르면 항목이 펼쳐지고, 항목을 누르면 날짜·금액을 고칠 수 있어요.</p></div>`;
  // 월별 기록
  const first = S.tx.filter(t => t.kind === 'loan').reduce((a, t) => t.date < a ? t.date : a, m + '-01').slice(0, 7);
  const months = []; for (let x = first; x <= (m > curM ? m : curM); x = addMonths(x, 1)) months.push(x);
  const hist = `<details class="card more"><summary>월별 기록</summary>
    <table class="plain st"><thead><tr><th></th>${accts.map(a => `<th>${esc(a.name)}</th>`).join('')}<th>이체 대상 합계</th></tr></thead><tbody>
    ${months.map(x => { const r = loanPlan(x); return `<tr class="${x === m ? 'cur' : ''}" data-goto="${x}"><th>${x.slice(2, 4)}.${x.slice(5)}</th>${accts.map(a => `<td>${won(acctTotals(r, a.name).paid)}</td>`).join('')}<td><b>${won(tAcc.reduce((s, a) => s + acctTotals(r, a.name).paid, 0))}</b></td></tr>`; }).join('')}
    </tbody></table></details>`;
  const manage = `<details class="card more"><summary>대출 항목 관리</summary>
    <table class="plain st"><thead><tr><th>항목</th><th>계좌</th><th>납부일</th><th>금액</th><th></th></tr></thead><tbody>
    ${(set.loans || []).map(l => `<tr class="${l.active === false ? 'dim' : ''}"><th>${esc(l.name)}</th><td>${esc(l.account)}</td><td>매월 ${l.day}일<span class="small"> (휴일이면 다음 영업일)</span></td><td>${l.variable ? '변동' : (() => { const e = loanEst(l, '9999-12'); return e.n > 1 && e.min !== e.max ? `${won(e.min)}~${won(e.max)}` : won(e.est); })()}</td><td><button class="link" data-el="${esc(l.id)}">수정</button></td></tr>`).join('')}
    </tbody></table>
    <div class="btns" style="margin-top:10px"><button class="outline" id="loanAdd">+ 대출 항목 추가</button><button class="outline" id="loanImp">엑셀 기록 다시 불러오기</button></div>
    <input type="file" id="loanFile" accept=".json" hidden>
    <p class="p" style="margin:8px 0 0">금액은 매달 조금씩 달라질 수 있어요. 예정 금액은 마지막 납부 금액이고, 실제 납부를 기록하면 자동으로 그 금액으로 바뀌어요.</p></details>`;
  const hw = +m.slice(0, 4) > HOLIDAY_YEARS_KNOWN ? `<div class="card small" style="color:var(--warn)">${m.slice(0, 4)}년 한국 공휴일 정보가 아직 앱에 없어서 주말만 반영했어요. 업데이트가 필요해요.</div>` : '';
  view.innerHTML = `<div class="home3 loans">${hw}${head}${sched}${mtRow}${hist}${manage}</div>`;
  view.querySelectorAll('[data-payg]').forEach(b => b.onclick = e => { e.preventDefault(); e.stopPropagation(); payGroup(groups[b.dataset.payg].filter(x => !x.done), b.dataset.payg, m); });
  $('#mtEdit') && ($('#mtEdit').onclick = async () => {
    const b2 = prompt(`${mt.name} 마통 사용 중인 금액 (은행 앱 잔액, 원)`, String(mt.balance)); if (b2 === null) return;
    const bal = evalAmt(String(b2).replace('-', '')); if (bal === null) return toast('금액을 확인해 주세요');
    const lim = prompt('마통 한도 (원)', String(mt.limit || '')); if (lim === null) return;
    await store.saveSettings({ ...S.settings, loanAccounts: accts.map(a => a.name === mt.name ? { ...a, balance: bal, limit: evalAmt(lim || '0') || 0, balanceDate: todayStr() } : a) }); toast('마통 잔액 저장됨');
  });
  view.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => { S.month = b.dataset.goto; render(); });
  view.querySelectorAll('[data-li]').forEach(b => b.onclick = () => loanItemDialog(rows.find(x => x.l.id === b.dataset.li), m));
  $('#addVar') && ($('#addVar').onclick = () => { const l = set.loans.find(l => l.variable && l.active !== false && !rows.some(x => x.l.id === l.id));
    const due = bizDay(m + '-' + pad(Math.min(l.day || 14, daysInMonth(m)))); loanItemDialog({ l, ps: [], paid: 0, done: false, ov: null, due, plan: 0, isNew: true }, m); });
  view.querySelectorAll('[data-el]').forEach(b => b.onclick = () => editLoan(set.loans.find(l => l.id === b.dataset.el)));
  $('#loanAdd') && ($('#loanAdd').onclick = () => editLoan());
  bindLoanImport();
}
function bindLoanImport() {
  $('#loanImp') && ($('#loanImp').onclick = () => $('#loanFile').click());
  $('#loanFile') && ($('#loanFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.type !== 'loans' || !Array.isArray(d.loans)) throw new Error('대출 기록 파일이 아니에요');
      if (!confirm(`대출 항목 ${d.loans.length}건, 납부 기록 ${d.payments.length}건을 불러올까요?\n(다른 가계부 데이터와 설정은 그대로예요. 같은 기록은 덮어써요)`)) return;
      await store.saveMany(d.payments.map(p => ({ ...p, amount: +p.amount })));
      await store.saveSettings({ ...S.settings, loans: d.loans, loanAccounts: d.accounts || S.settings.loanAccounts || LOAN_ACCTS_DEFAULT });
      toast(`대출 ${d.loans.length}건 · 기록 ${d.payments.length}건 불러옴`);
    } catch (err) { toast('불러오기 실패: ' + err.message, 4000); }
    e.target.value = '';
  });
}
/** 그날 예정 건을 예정 날짜·금액 그대로 '빠져나감'으로 기록 (나중에 각각 수정 가능) */
async function payGroup(xs, date, month) {
  const xs2 = xs.filter(x => x.plan > 0); if (!xs2.length) return;
  const ts = xs2.map(x => ({ id: `loan-${x.l.id}-${month}`, date: x.due, kind: 'loan', loanId: x.l.id, account: x.l.account, cat: x.l.name, amount: x.plan, memo: '', ts: Date.now() }));
  await store.saveMany(ts);
  undoable(`${ts.length}건 빠져나감으로 기록 · ${won(ts.reduce((s, t) => s + t.amount, 0))} · 다르면 항목을 눌러 수정`, async () => { for (const t of ts) await store.deleteTx(t.id); });
}
/** 항목 하나: 날짜·금액·납부 여부를 한 화면에서 수정 */
function loanItemDialog(x, month) {
  if (!x) return;
  const l = x.l, first = month + '-01', last = month + '-' + pad(daysInMonth(month));
  const amt = x.done ? x.paid : x.plan, date = x.done ? x.ps[0].date : x.due;
  alertBox(`<h3>${esc(l.name)} · ${+month.slice(5)}월</h3><p class="small" style="margin-bottom:10px">${esc(l.account)} 계좌${x.range?.n ? ` · 최근 ${x.range.min === x.range.max ? won(x.range.min) : `${won(x.range.min)}~${won(x.range.max)}`}` : ''}</p>
    <div class="form-grid">
      <label>금액 (원)<input id="liAmt" inputmode="numeric" value="${amt || ''}" placeholder="${l.variable ? '청구액' : ''}"></label>
      <label>날짜<input id="liDate" type="date" value="${date}" min="${first}" max="${last}"></label>
      <label style="grid-column:1/-1">상태<select id="liSt"><option value="paid" ${x.done || (x.isNew && date <= todayStr()) ? 'selected' : ''}>빠져나감 (실제 기록)</option><option value="plan" ${!x.done && !(x.isNew && date <= todayStr()) ? 'selected' : ''}>예정</option></select></label>
    </div>
    <div class="btns" style="margin-top:14px">${x.isNew ? '' : `<button class="ghost danger" id="liDel">${l.variable ? '이번 달 카드 대금 지우기' : x.done ? '기록 지우기 (예정으로)' : x.ov ? '수정 취소 (자동 예상으로)' : ''}</button>`}<button class="ghost" id="liCancel">닫기</button><button class="primary" id="liSave">저장</button></div>`);
  const box = $('#infoBox'); box.querySelector('.sheet-actions')?.remove();
  const delBtn = $('#liDel'); if (delBtn && !delBtn.textContent) delBtn.remove();
  const key = month + '|' + l.id, setOv = async v => { const lp = { ...(S.settings.loanPlanned || {}) }; if (v) lp[key] = v; else delete lp[key]; await store.saveSettings({ ...S.settings, loanPlanned: lp }); };
  $('#liCancel').onclick = () => box.hidden = true;
  $('#liSave').onclick = async () => {
    const a = evalAmt($('#liAmt').value || ''), d = $('#liDate').value, st = $('#liSt').value;
    if (!a) return toast('금액을 넣어 주세요');
    if (!d || ym(d) !== month) return toast(`${+month.slice(5)}월 날짜로 넣어 주세요`);
    box.hidden = true;
    const id = `loan-${l.id}-${month}`;
    if (st === 'paid') {
      for (const p of x.ps) if (p.id !== id) await store.deleteTx(p.id);
      await store.saveTx({ id, date: d, kind: 'loan', loanId: l.id, account: l.account, cat: l.name, amount: a, memo: '', ts: Date.now() });
      if (x.ov || l.variable) await setOv(l.variable ? { amount: a, date: d } : null);
      toast(`${l.name} ${+d.slice(5, 7)}/${+d.slice(8)} ${won(a)} 빠져나감`);
    } else {
      for (const p of x.ps) await store.deleteTx(p.id);
      const auto = bizDay(month + '-' + pad(Math.min(l.day || 1, daysInMonth(month))));
      await setOv(l.variable || a !== loanEst(l, month).est || d !== auto ? { amount: a, date: d } : null);
      toast(`${l.name} 예정 ${+d.slice(5, 7)}/${+d.slice(8)} ${won(a)}`);
    }
  };
  delBtn && delBtn.isConnected && (delBtn.onclick = async () => {
    box.hidden = true;
    for (const p of x.ps) await store.deleteTx(p.id);
    if (l.variable || !x.done) await setOv(null);
    toast(l.variable ? '이번 달 카드 대금 지움' : x.done ? '기록 지움 · 예정으로 돌아감' : '자동 예상으로 돌아감');
  });
}
async function editLoan(l) {
  const isNew = !l; l = l || { id: 'L' + uid(), name: '', account: '신한', day: 10, amount: 0, active: true };
  const accts = (S.settings.loanAccounts || LOAN_ACCTS_DEFAULT).map(a => a.name);
  alertBox(`<h3>${isNew ? '대출 항목 추가' : '대출 항목 수정'}</h3><div class="form-grid" style="margin-top:8px">
    <label style="grid-column:1/-1">이름<input id="lnName" value="${esc(l.name)}" placeholder="예: 신한 학자금"></label>
    <label>계좌<select id="lnAcct">${accts.map(a => `<option ${a === l.account ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
    <label>매월 납부일<input id="lnDay" inputmode="numeric" value="${l.day}"></label>
    <label>금액 (원)<input id="lnAmt" inputmode="numeric" value="${l.variable ? '' : l.amount}" placeholder="변동이면 비움"></label>
    <label>상태<select id="lnAct"><option value="1" ${l.active !== false ? 'selected' : ''}>상환 중</option><option value="0" ${l.active === false ? 'selected' : ''}>완납 · 숨김</option></select></label></div>
    <div class="btns" style="margin-top:12px">${isNew ? '' : '<button class="ghost danger" id="lnDel">삭제</button>'}<button class="primary" id="lnSave">저장</button></div>`);
  const box = $('#infoBox'); box.querySelector('.sheet-actions')?.remove();
  $('#lnSave').onclick = async () => {
    const name = $('#lnName').value.trim(); if (!name) return toast('이름을 넣어 주세요');
    const amt = evalAmt($('#lnAmt').value || '0') || 0, day = Math.min(31, Math.max(1, parseInt($('#lnDay').value) || 1));
    const nl = { ...l, name, account: $('#lnAcct').value, day, amount: amt, variable: !amt, active: $('#lnAct').value === '1' };
    const loans = isNew ? [...(S.settings.loans || []), nl] : S.settings.loans.map(x => x.id === l.id ? nl : x);
    box.hidden = true; await store.saveSettings({ ...S.settings, loans, loanAccounts: S.settings.loanAccounts || LOAN_ACCTS_DEFAULT }); toast('저장됨');
  };
  $('#lnDel') && ($('#lnDel').onclick = async () => { if (!confirm('이 대출 항목을 삭제할까요? (납부 기록은 남아요)')) return; box.hidden = true; await store.saveSettings({ ...S.settings, loans: S.settings.loans.filter(x => x.id !== l.id) }); });
}

/* ───── 페이슬립 PDF 읽기 ───── */
function slipLines(items) {
  const rows = [];
  for (const it of items) { if (!it.str.trim()) continue; const y = it.transform[5], x = it.transform[4];
    let r = rows.find(r => Math.abs(r.y - y) < 3); if (!r) rows.push(r = { y, xs: [] }); r.xs.push({ x, s: it.str.trim() }); }
  return rows.sort((a, b) => b.y - a.y).map(r => r.xs.sort((a, b) => a.x - b.x).map(o => o.s).join(' '));
}
function parseSlip(lines) {
  const T = lines.join('\n'), num = s => parseFloat(String(s).replace(/[$,]/g, ''));
  const g = (re, i = 1) => { const m = T.match(re); return m ? m[i] : null; };
  const dmy = s => s ? `${s.slice(6, 10)}-${s.slice(3, 5)}-${s.slice(0, 2)}` : null;
  const pay = dmy(g(/Payment Date:\s*(\d\d\/\d\d\/\d{4})/));
  const period = g(/Pay Period:\s*(\d\d\/\d\d\/\d{4})\s*-\s*(\d\d\/\d\d\/\d{4})/, 2);
  if (!pay) throw new Error('지급일(Payment Date)을 못 찾았어요');
  const pi = lines.findIndex(l => /^PAID BY/i.test(l.trim()) || /PAID BY$/i.test(l.trim()));
  const employer = pi >= 0 ? (lines[pi + 1] || '').replace(/^.*?([A-Z][A-Z &'.-]+(PTY|LTD|LIMITED)[A-Z .]*)$/, '$1').trim() : '';
  const basis = /Employment Basis:\s*(Casual|Part-time|Full-time)/i.exec(T)?.[1] || '';
  const h = { ord: 0, sat: 0, sun: 0, ot: 0 }, amt = { ord: 0, sat: 0, sun: 0, ot: 0 }; let rate = 0;
  const wl = /^(.+?)\s+(\d+(?:\.\d+)?)\s+\$([\d,.]+)\s+\$([\d,.]+)/;
  for (const l of lines) { const m = wl.exec(l); if (!m || !/hourly|saturday|sunday|overtime|public holiday|ordinary|base/i.test(m[1])) continue; const name = m[1], hrs = num(m[2]), r = num(m[3]), a = num(m[4]);
    const k = /overtime/i.test(name) ? 'ot' : /saturday/i.test(name) ? 'sat' : /sunday|public holiday/i.test(name) ? 'sun' : 'ord';
    h[k] += hrs; amt[k] += a; if (k === 'ord' && !rate) rate = r; }
  const gross = num(g(/Total Earnings:\s*\$([\d,.]+)/)), net = num(g(/Net Pay:\s*\$([\d,.]+)/));
  const line = re => lines.find(l => re.test(l)) || '';
  const lastAmt = (l, i) => { const ms = l.match(/\$[\d,.]+/g) || []; return ms.length > i ? num(ms[i]) : 0; };
  const tax = lastAmt(line(/^PAYG\b/), 0), sup = lastAmt(line(/^(SGC|Super(?!annuation))/i), 0);
  const lv = re => { const ns = (line(re).match(/[\d.]+/g) || []).map(Number); return ns.length >= 3 ? { acc: ns[ns.length - 3], used: ns[ns.length - 2], bal: ns[ns.length - 1] } : null; };
  const fund = (line(/^(SGC|Super(?!annuation))/i).match(/-\s*([A-Za-z][A-Za-z ]+?)\s*-/) || [])[1] || '';
  return { pay, periodEnd: dmy(period), employer, basis, rate, h, amt, gross, net, tax, sup, fund, annual: lv(/^Annual Leave/i), sick: lv(/^(Sick|Personal)/i) };
}
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/';
async function readSlipPdf(file) {
  const pdfjs = await import(PDFJS + 'pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  let items = []; for (let i = 1; i <= doc.numPages; i++) items = items.concat((await (await doc.getPage(i)).getTextContent()).items);
  const lines = slipLines(items), sl = parseSlip(lines);
  sl.freq = /Pay Frequency:\s*Fortnightly/i.test(lines.join(' ')) ? 'fortnightly' : /Pay Frequency:\s*Weekly/i.test(lines.join(' ')) ? 'weekly' : /Pay Frequency:\s*Monthly/i.test(lines.join(' ')) ? 'monthly' : null;
  if (!sl.gross || sl.net == null) throw new Error('금액을 못 찾았어요');
  sl.bytes = bytes; sl.fileName = file.name;
  return sl;
}
const bytesB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const slipFileName = (date, job) => `Payslip_${date}_${String(job || '').replace(/[^\w가-힣-]+/g, '')}.pdf`;
async function downloadSlip(t) {
  try {
    const f = await store.getFile(t.id); if (!f) return toast('저장된 PDF가 없어요. 페이슬립을 다시 올리면 저장돼요', 3500);
    download(f.name || slipFileName(t.date, t.pay.job), Uint8Array.from(atob(f.data), c => c.charCodeAt(0)), 'application/pdf');
  } catch (e) { toast('받기 실패: ' + e.message, 4000); }
}
/** 페이슬립 모아보기 (모든 달) */
function slipsListHTML(all) {
  const ss = S.tx.filter(t => t.pay?.slip).sort((a, b) => b.date.localeCompare(a.date)), show = all ? ss : ss.slice(0, 6);
  if (!ss.length) return '';
  return `<div class="card slips"><div class="wh"><b>페이슬립 모아보기 <span class="small">${ss.length}장</span></b>${ss.some(t => t.pay.file) ? '<button class="link" id="slipAll">PDF 모두 받기</button>' : ''}</div>
    ${show.map(t => `<div class="slr"><span class="sld">${t.date.slice(2, 4)}.${t.date.slice(5, 7)}.${t.date.slice(8)}</span>
      <span class="slj">${esc(jobName(t))}<span class="small"> ${r2(ordHrs(t.pay) + (t.pay.ot || 0))}h · 세전 ${money(t.pay.gross ?? 0)}</span></span>
      <b class="num">${money(t.amount)}</b>
      ${t.pay.file ? `<button class="chip" data-slipdl="${esc(t.id)}">PDF</button>` : '<span class="small" style="text-align:center">PDF 없음</span>'}</div>`).join('')}
    ${!all && ss.length > 6 ? `<button class="link" id="slipMore" style="margin-top:6px">전체 ${ss.length}장 보기</button>` : ''}</div>`;
}
function bindSlips() {
  view.querySelectorAll('[data-slipdl]').forEach(b => b.onclick = () => downloadSlip(S.tx.find(t => t.id === b.dataset.slipdl)));
  $('#slipMore') && ($('#slipMore').onclick = () => { S.slipAll = true; render(); });
  $('#slipAll') && ($('#slipAll').onclick = async () => { const ss = S.tx.filter(t => t.pay?.slip && t.pay.file); toast(`${ss.length}장 받는 중…`); for (const t of ss) { await downloadSlip(t); await new Promise(r => setTimeout(r, 400)); } });
}
const prettyCo = s => s.replace(/\b(PTY|LTD|LIMITED|P\/L)\b\.?/gi, '').trim().toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
/** 페이슬립 여러 장 → 수입 기록 + 직장 설정(시급·형태·leave 잔액) + Super 펀드 */
async function importSlips(files) {
  toast('페이슬립 읽는 중…', 20000);
  const slips = [], fails = [];
  for (const f of files) { try { slips.push(await readSlipPdf(f)); } catch (e) { fails.push(`${f.name}: ${e.message}`); } }
  if (!slips.length) return alertBox(`<h3>페이슬립을 못 읽었어요</h3><p class="p">${fails.map(esc).join('<br>')}</p>`);
  slips.sort((a, b) => a.pay.localeCompare(b.pay));
  let jobs = getJobs().map(j => ({ ...j })); const set = { ...S.settings };
  const norm = x => (x || '').toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
  const txs = [], dels = [];
  for (const sl of slips) {
    let j = jobs.find(j => j.employer && norm(j.employer) === norm(sl.employer)) || jobs.find(j => norm(j.name) && norm(sl.employer).includes(norm(j.name)));
    if (!j && jobs.length === 1 && !jobs[0].employer) { j = jobs[0]; if (/^(job ?\d*|기본 직장)$/i.test(j.name)) j.name = prettyCo(sl.employer); }
    if (!j) { j = { id: 'j' + uid(), name: prettyCo(sl.employer) || '새 직장', ...JOB_DEFAULT }; jobs.push(j); }
    j.employer = sl.employer;
    const ote = sl.gross - sl.amt.ot, id = `slip-${norm(sl.employer).slice(0, 20)}-${sl.pay}`;
    const pay = { ord: sl.h.ord, sat: sl.h.sat, sun: sl.h.sun, ot: sl.h.ot, rate: sl.rate, satL: sl.h.sat ? r2(sl.amt.sat / sl.h.sat / sl.rate * 100) / 100 : j.satL,
      sunL: sl.h.sun ? r2(sl.amt.sun / sl.h.sun / sl.rate * 100) / 100 : j.sunL, otL: sl.h.ot ? r2(sl.amt.ot / sl.h.ot / sl.rate * 100) / 100 : j.otL,
      payg: sl.gross ? Math.round(sl.tax / sl.gross * 1e4) / 1e4 : 0, super: ote ? Math.round(sl.sup / ote * 1000) / 1000 : j.super,
      jobId: j.id, job: j.name, gross: sl.gross, tax: sl.tax, supAmt: sl.sup, basis: sl.basis, period: sl.periodEnd, slip: true, lvA: sl.annual, lvS: sl.sick,
      file: sl.bytes.length <= 700 * 1024 ? { name: slipFileName(sl.pay, j.name), size: sl.bytes.length } : null };
    sl.id = id;
    txs.push({ id, ts: Date.now(), date: sl.pay, kind: 'income', cat: j.name, src: 'AU', amount: sl.net, memo: '페이슬립', pay });
    // 같은 지급(같은 금액, 7일 이내)으로 이미 적어 둔 기록은 페이슬립 기록으로 교체
    S.tx.filter(t => t.kind === 'income' && t.id !== id && Math.abs(t.amount - sl.net) < 0.01 && Math.abs(parseD(t.date) - parseD(sl.pay)) <= 7 * 864e5).forEach(t => dels.push(t));
    const latest = S.tx.filter(t => t.pay?.slip && jobOf(t) === j.id).reduce((a, t) => t.date > a ? t.date : a, '');
    if (sl.pay >= latest) Object.assign(j, { rate: sl.rate || j.rate, satL: pay.satL, sunL: pay.sunL, otL: pay.otL, payg: pay.payg, super: pay.super,
      empType: /casual/i.test(sl.basis) ? 'casual' : sl.basis ? 'perm' : j.empType, freq: sl.freq || j.freq, anchor: sl.freq === 'fortnightly' ? sl.pay : j.anchor,
      leaveBase: sl.annual ? { annual: sl.annual.bal, personal: sl.sick?.bal ?? 0, date: sl.pay } : j.leaveBase });
  }
  const fund = slips.map(x => x.fund).filter(Boolean).pop();
  if (fund && !(set.superFund || {}).name) set.superFund = { ...(set.superFund || {}), name: fund };
  const prevSettings = S.settings, oldTx = dels.slice();
  let fileFail = 0;
  for (const x of slips) { const t = txs.find(t => t.id === x.id); if (!t.pay.file) { fileFail++; continue; }
    try { await store.saveFile(x.id, { name: t.pay.file.name, type: 'application/pdf', data: bytesB64(x.bytes) }); } catch (e) { console.warn(e); t.pay.file = null; fileFail++; } }
  await store.saveMany(txs);
  for (const t of dels) if (!txs.some(x => x.id === t.id)) await store.deleteTx(t.id);
  await store.saveSettings({ ...set, jobs });
  toast(`페이슬립 ${slips.length}장 반영 완료`);
  const last = slips[slips.length - 1], lj = jobs.find(j => j.employer === last.employer);
  alertBox(`<h3>페이슬립 ${slips.length}장 반영됨</h3>
    <table class="plain st" style="margin:8px 0"><thead><tr><th>지급일</th><th>시간</th><th>세전</th><th>실수령</th><th>Super</th></tr></thead><tbody>
    ${slips.map(x => `<tr><th>${+x.pay.slice(5, 7)}/${+x.pay.slice(8)}</th><td>${r2(x.h.ord + x.h.sat + x.h.sun + x.h.ot)}h</td><td>${money(x.gross)}</td><td><b>${money(x.net)}</b></td><td>${money(x.sup)}</td></tr>`).join('')}</tbody></table>
    <p class="p">${esc(lj?.name || '')}: ${esc(last.basis || '')} · 시급 ${money(last.rate)}${last.annual ? ` · Annual ${last.annual.bal}h · Personal ${last.sick?.bal ?? 0}h` : ''}${dels.length ? `<br>이미 적어 둔 같은 지급 ${dels.length}건은 페이슬립 기록으로 바꿨어요.` : ''}${fileFail ? `<br><span class="neg">PDF 원본 ${fileFail}장은 저장 못 했어요 (700KB 초과 등)</span>` : '<br>PDF 원본도 저장돼서 폰·PC 어디서든 받을 수 있어요.'}${fails.length ? `<br><span class="neg">못 읽음: ${fails.map(esc).join(', ')}</span>` : ''}</p>
    <div class="btns"><button class="outline" id="goSup">연금·Leave 보기</button><button class="ghost" id="slipUndo">되돌리기</button></div>`);
  $('#goSup').onclick = () => { $('#infoBox').hidden = true; S.tab = 'super'; render(); };
  $('#slipUndo').onclick = async () => { $('#infoBox').hidden = true; for (const t of txs) { await store.deleteTx(t.id); await store.deleteFile?.(t.id).catch?.(() => { }); } if (oldTx.length) await store.saveMany(oldTx); await store.saveSettings(prevSettings); toast('되돌림'); };
}
/* ───── 연금(Super) · Leave ───── */
const ANNUAL_RATE = 1 / 13, PERSONAL_RATE = 1 / 26; // 4주/년, 10일/년 = 일한 정규 시간의 1/13, 1/26 (full·part-time)
const DASP_TAX = { other: 0.35, whm: 0.65 };
const slipsOf = jobId => S.tx.filter(t => t.pay && jobOf(t) === jobId);
const ordHrs = p => (p.ord || 0) + (p.sat || 0) + (p.sun || 0);
function leaveOf(j) {
  const b = j.leaveBase || {}, from = b.date || '0000';
  const hrs = slipsOf(j.id).filter(t => t.date > from && !/casual/i.test(t.pay.basis || '')).reduce((a, t) => a + ordHrs(t.pay), 0);
  const taken = (S.settings.leaveTaken || []).filter(x => x.jobId === j.id && x.date > from);
  const used = type => taken.filter(x => x.type === type).reduce((a, x) => a + x.hrs, 0);
  const annualX = (b.annual || 0) + hrs * ANNUAL_RATE - used('annual'), annual = r2(annualX), personal = r2((b.personal || 0) + hrs * PERSONAL_RATE - used('personal'));
  const load = j.leaveLoad ?? 0.175, gross = r2(Math.max(annualX, 0) * j.rate * (1 + load)), net = r2(gross * (1 - (j.payg || 0)));
  return { annual, personal, hrs: r2(hrs), gross, net, load, from: b.date };
}
function superOf() {
  const f = S.settings.superFund || {}, from = f.date || '0000';
  const add = r2(S.tx.filter(t => t.pay && t.date > from).reduce((a, t) => a + (t.pay.supAmt ?? payCalc(t.pay).sup), 0));
  const bal = r2((f.balance || 0) + add), tax = DASP_TAX[f.visa || 'other'];
  return { f, add, bal, tax, dasp: r2(bal * (1 - tax)) };
}
/** 지급일별 leave 쌓인 내역: 페이슬립 값이 있으면 그대로, 없으면 근무시간으로 계산 */
function leaveHistory(j) {
  const rows = [], taken = (S.settings.leaveTaken || []).filter(x => x.jobId === j.id);
  const ev = [...slipsOf(j.id).filter(t => !/casual/i.test(t.pay.basis || '')).map(t => ({ d: t.date, t })), ...taken.map(x => ({ d: x.date, x }))].sort((a, b) => a.d.localeCompare(b.d) || (a.t ? -1 : 1));
  let A = 0, P = 0; const b = j.leaveBase;
  for (const e of ev) {
    if (e.x) { if (e.x.type === 'annual') A -= e.x.hrs; else P -= e.x.hrs; rows.push({ d: e.d, used: e.x }); continue; }
    const pay = e.t.pay, hrs = ordHrs(pay);
    if (pay.lvA) { A = pay.lvA.bal; P = pay.lvS?.bal ?? P; rows.push({ d: e.d, hrs, a: pay.lvA.acc, p: pay.lvS?.acc ?? 0, A, P, real: true }); continue; }
    if (b?.date && e.d <= b.date) { if (e.d === b.date) { A = b.annual || 0; P = b.personal || 0; } rows.push({ d: e.d, hrs, a: null, p: null, A, P, real: e.d === b.date }); continue; }
    const a = hrs * ANNUAL_RATE, p = hrs * PERSONAL_RATE; A += a; P += p; rows.push({ d: e.d, hrs, a, p, A, P, real: false });
  }
  return rows.reverse();
}
/** Super 쌓인 내역 (지급일별) */
function superHistHTML() {
  const f = S.settings.superFund || {}, from = f.date || '0000';
  const ts = S.tx.filter(t => t.pay && t.date > from).sort((a, b) => a.date.localeCompare(b.date));
  if (!ts.length && !f.date) return '';
  let cum = f.date ? (f.balance || 0) : 0;
  const rows = ts.map(t => { const p = t.pay, sup = p.supAmt ?? payCalc(p).sup, ote = p.gross != null ? p.gross - (p.ot || 0) * p.rate * (p.otL || 1.5) : (p.ord + (p.sat || 0) * p.satL + (p.sun || 0) * p.sunL) * p.rate; cum += sup;
    return { d: t.date, job: jobName(t), ote, sup, cum, real: p.supAmt != null }; }).reverse();
  const fd = d => `${d.slice(2, 4)}.${d.slice(5, 7)}.${d.slice(8)}`;
  return `<div class="card"><div class="wh"><b>Super 쌓인 내역</b><span class="small">초과근무 뺀 급여 × Super % · <span class="tag">예상</span>은 근무시간으로 계산</span></div>
    <table class="plain st lvh"><thead><tr><th>지급일</th><th class="nx">직장</th><th class="inc">대상 급여</th><th>Super +</th><th>누적</th></tr></thead><tbody>
    ${rows.map(r => `<tr><th>${fd(r.d)}${r.real ? '' : ' <span class="tag">예상</span>'}</th><td class="nx">${esc(r.job)}</td><td class="inc">${money(r.ote)}</td><td>+${money(r.sup)}</td><td><b>${money(r.cum)}</b></td></tr>`).join('')}
    ${f.date ? `<tr class="dim"><th>${fd(f.date)}</th><td class="nx">${esc(f.name || '펀드')}</td><td class="inc"></td><td>펀드 잔액</td><td><b>${money(f.balance || 0)}</b></td></tr>` : ''}
    </tbody></table></div>`;
}
function renderSuper() {
  const jobs = getJobs(), su = superOf(), perm = jobs.filter(j => j.empType === 'perm'), L = perm.map(j => ({ j, ...leaveOf(j) }));
  const lv = { net: L.reduce((a, x) => a + x.net, 0), gross: L.reduce((a, x) => a + x.gross, 0), annual: L.reduce((a, x) => a + x.annual, 0), personal: L.reduce((a, x) => a + x.personal, 0) };
  const fd = d => d ? `${d.slice(2, 4)}.${+d.slice(5, 7)}.${+d.slice(8)}` : '';
  view.innerHTML = `<div class="home3 supv">
    <div class="sup2">
      <button class="card sbig" id="supEdit"><div class="bl">Super 예상 잔액</div><div class="lbig num">${money(su.bal)}</div>
        <div class="small">${su.f.date ? `펀드 ${money(su.f.balance || 0)} (${fd(su.f.date)}) + 이후 적립 ${money(su.add)}` : `적립 합계 ${money(su.add)} · 펀드 잔액을 넣어 주세요`}</div>
        <div class="sline"><span>출국 시 받을 돈 (DASP, 세금 ${su.tax * 100}%)</span><b class="num">${money(su.dasp)}</b></div></button>
      <div class="card sbig"><div class="bl">쓸 수 있는 Leave</div>
        <div class="lv2"><div><span>Annual</span><b class="num">${r2(lv.annual)}<small>시간</small></b></div><div><span>Sick (Personal)</span><b class="num">${r2(lv.personal)}<small>시간</small></b></div></div>
        <div class="small">${perm.length ? '쓴 휴가는 아래 직장을 눌러 기록하면 빠져요' : '페이슬립을 올리거나, 아래에서 Leave가 쌓이는 직장을 골라 주세요'}</div>
        <div class="sline"><span>퇴사 시 예상 환급금 (Annual, 세후)</span><b class="num">${money(lv.net)}</b></div></div>
    </div>
    <div class="card"><div class="wh"><b>직장별</b><span class="small">누르면 고용형태·페이슬립 잔액·쓴 휴가를 고칠 수 있어요</span></div>
      <table class="plain st jt"><thead><tr><th>직장</th><th class="nx">형태</th><th>Annual</th><th>Personal</th><th>환급금 (세후)</th></tr></thead><tbody>
      ${jobs.map(j => { const x = j.empType === 'perm' ? leaveOf(j) : null;
        return `<tr data-jl="${esc(j.id)}"><th>${esc(j.name)}</th><td class="nx">${j.empType === 'perm' ? 'Part/Full-time' : j.empType === 'casual' ? 'Casual' : '<span class="tag">선택</span>'}</td>
        ${x ? `<td>${x.annual}h</td><td>${x.personal}h</td><td><b>${money(x.net)}</b></td>` : `<td colspan="3" class="small">${j.empType === 'casual' ? 'Casual은 leave 없음 (대신 시급에 25% loading 포함)' : ''}</td>`}</tr>`; }).join('')}
      </tbody></table></div>
    ${perm.map(j => { const hs = leaveHistory(j); if (!hs.length) return '';
      const f = v => v == null ? '—' : (Math.round(v * 100) / 100).toFixed(2);
      return `<div class="card"><div class="wh"><b>${esc(j.name)} · Leave 쌓인 내역</b><span class="small">시간 · <span class="tag">예상</span>은 근무시간으로 계산</span></div>
      <table class="plain st lvh"><thead><tr><th>지급일</th><th class="nx">근무</th><th class="inc">Annual +</th><th>Annual</th><th class="inc">Personal +</th><th>Personal</th></tr></thead><tbody>
      ${hs.map(r => r.used ? `<tr class="dim"><th>${r.d.slice(5).replace('-', '/')}</th><td class="nx"></td><td colspan="4">${r.used.type === 'annual' ? 'Annual' : 'Personal'} ${r.used.hrs}시간 사용</td></tr>`
        : `<tr><th>${r.d.slice(5).replace('-', '/')}${r.real ? '' : ' <span class="tag">예상</span>'}</th><td class="nx">${r2(r.hrs)}h</td><td class="inc">${r.a == null ? '—' : '+' + f(r.a)}</td><td><b>${f(r.A)}</b></td><td class="inc">${r.p == null ? '—' : '+' + f(r.p)}</td><td><b>${f(r.P)}</b></td></tr>`).join('')}
      </tbody></table></div>`; }).join('')}
    ${superHistHTML()}
    <p class="small" style="padding:0 4px">Annual은 일한 정규 시간(초과근무 제외)의 1/13, Personal은 1/26씩 쌓여요. 환급금 = Annual 시간 × 시급 × (1 + loading) − PAYG. 실제 금액은 Award·계약·세금에 따라 달라질 수 있어요.</p>
  </div>`;
  $('#supEdit').onclick = superDialog;
  view.querySelectorAll('[data-jl]').forEach(r => r.onclick = () => leaveDialog(jobs.find(j => j.id === r.dataset.jl)));
}
function dlg(html, onSave) {
  alertBox(html + `<div class="btns" style="margin-top:14px;justify-content:flex-end"><button class="ghost" id="dCancel">닫기</button><button class="primary" id="dSave">저장</button></div>`);
  const box = $('#infoBox'); box.querySelector('.sheet-actions')?.remove();
  $('#dCancel').onclick = () => box.hidden = true;
  $('#dSave').onclick = async () => { if (await onSave() !== false) box.hidden = true; };
  return box;
}
function superDialog() {
  const f = S.settings.superFund || {};
  dlg(`<h3>Super 펀드</h3><p class="small" style="margin-bottom:10px">펀드 앱에 나온 잔액과 날짜를 넣으면, 그 뒤 페이슬립의 Super만 더해서 보여줘요.</p>
    <div class="form-grid"><label style="grid-column:1/-1">펀드 이름<input id="sfN" value="${esc(f.name || '')}" placeholder="예: AustralianSuper"></label>
    <label>잔액 ($)<input id="sfB" inputmode="decimal" value="${f.balance ?? ''}"></label><label>기준일<input id="sfD" type="date" value="${f.date || todayStr()}"></label>
    <label style="grid-column:1/-1">비자 (출국 시 DASP 세율)<select id="sfV"><option value="other" ${f.visa !== 'whm' ? 'selected' : ''}>학생·기타 비자 (35%)</option><option value="whm" ${f.visa === 'whm' ? 'selected' : ''}>워킹홀리데이 417/462 (65%)</option></select></label></div>`,
  async () => {
    const b = evalAmt($('#sfB').value || '0'); if (b === null) { toast('잔액을 확인해 주세요'); return false; }
    await store.saveSettings({ ...S.settings, superFund: { name: $('#sfN').value.trim(), balance: b, date: $('#sfD').value, visa: $('#sfV').value } }); toast('Super 저장됨');
  });
}
function leaveDialog(j) {
  if (!j) return;
  const b = j.leaveBase || {}, taken = (S.settings.leaveTaken || []).filter(x => x.jobId === j.id).sort((a, c) => c.date.localeCompare(a.date));
  const box = dlg(`<h3>${esc(j.name)} · Leave</h3>
    <div class="form-grid">
      <label style="grid-column:1/-1">고용형태<select id="lvT"><option value="casual" ${j.empType !== 'perm' ? 'selected' : ''}>Casual (leave 없음)</option><option value="perm" ${j.empType === 'perm' ? 'selected' : ''}>Part-time / Full-time (leave 쌓임)</option></select></label>
      <div class="perm-only" style="grid-column:1/-1;display:contents">
      <label>페이슬립 Annual 잔액 (시간)<input id="lvA" inputmode="decimal" value="${b.annual ?? ''}" placeholder="모르면 비워 두기"></label>
      <label>페이슬립 Personal 잔액 (시간)<input id="lvP" inputmode="decimal" value="${b.personal ?? ''}" placeholder="모르면 비워 두기"></label>
      <label>잔액 기준일 (페이슬립 날짜)<input id="lvD" type="date" value="${b.date || ''}"></label>
      <label>Leave loading (%)<input id="lvL" inputmode="decimal" value="${r2((j.leaveLoad ?? 0.175) * 100)}"></label></div>
    </div>
    <div class="perm-only"><div class="h2" style="margin-top:14px;font-size:14px">쓴 휴가</div>
      <div class="lvadd"><input id="lvTD" type="date" value="${todayStr()}"><select id="lvTT"><option value="annual">Annual</option><option value="personal">Personal</option></select><input id="lvTH" inputmode="decimal" placeholder="시간"><button class="chip" id="lvTAdd">추가</button></div>
      ${taken.map(x => `<div class="set-row small"><span>${x.date} · ${x.type === 'annual' ? 'Annual' : 'Personal'} ${x.hrs}시간</span><button class="link" data-lvdel="${x.id}">삭제</button></div>`).join('') || '<p class="small">기록 없음</p>'}
    </div>`,
  async () => { await store.saveSettings({ ...S.settings, jobs: formJobs() }); toast(`${j.name} 저장됨`); });
  function formJobs() {
    const num = v => v.trim() === '' ? undefined : parseFloat(v);
    const nb = { annual: num($('#lvA').value), personal: num($('#lvP').value), date: $('#lvD').value || undefined };
    return getJobs().map(x => x.id === j.id ? { ...x, empType: $('#lvT').value, leaveLoad: (parseFloat($('#lvL').value) || 0) / 100, leaveBase: nb } : x);
  }
  const tog = () => box.querySelectorAll('.perm-only').forEach(e => e.style.display = $('#lvT').value === 'perm' ? '' : 'none');
  $('#lvT').onchange = tog; tog();
  $('#lvTAdd').onclick = async () => {
    const h = parseFloat($('#lvTH').value); if (!h) return toast('시간을 넣어 주세요');
    await store.saveSettings({ ...S.settings, jobs: formJobs(), leaveTaken: [...(S.settings.leaveTaken || []), { id: uid(), jobId: j.id, type: $('#lvTT').value, date: $('#lvTD').value, hrs: h }] });
    toast('휴가 기록됨'); leaveDialog(getJobs().find(x => x.id === j.id));
  };
  box.querySelectorAll('[data-lvdel]').forEach(b2 => b2.onclick = async () => {
    await store.saveSettings({ ...S.settings, jobs: formJobs(), leaveTaken: (S.settings.leaveTaken || []).filter(x => x.id !== b2.dataset.lvdel) });
    leaveDialog(getJobs().find(x => x.id === j.id));
  });
}
function renderIncome() {
  const jobs = getJobs();
  if (!jobs.find(j => j.id === payDraft.jobId)) payDraft.jobId = jobs[0].id;
  const p = jobs.find(j => j.id === payDraft.jobId);
  if (!payDraft.dateTouched) payDraft.date = payDate(p, -1) || todayStr();
  const list = monthTx(S.month).filter(t => t.kind === 'income').sort((a, b) => b.date.localeCompare(a.date));
  const kr = list.filter(t => t.src === 'KR').reduce((a, t) => a + t.amount, 0), au = list.filter(t => t.src !== 'KR').reduce((a, t) => a + t.amount, 0);
  const slips = list.filter(t => t.pay);
  const perJob = jobs.map(j => {
    const ts = slips.filter(t => jobOf(t) === j.id);
    return { j, n: ts.length, hrs: ts.reduce((a, t) => a + t.pay.ord + t.pay.sat + t.pay.sun + t.pay.ot, 0), net: ts.reduce((a, t) => a + t.amount, 0) };
  }).filter(o => o.n);
  view.innerHTML = `
    <div class="stats" style="grid-template-columns:1fr 1fr 1fr">
      <div class="stat"><div class="label">총 수입</div><div class="v num">${money0(kr + au)}</div></div>
      <div class="stat"><div class="label">AU</div><div class="v num">${money0(au)}</div></div>
      <div class="stat"><div class="label">KR</div><div class="v num">${money0(kr)}</div></div>
    </div>
    <div class="two-col"><div class="card">
      <div class="h2">직장별 <span class="label">이 달 받은 금액 · 다음 페이일</span></div>
        ${jobs.map(j => { const o = perJob.find(x => x.j.id === j.id), nx = payDate(j, 1);
          return `<div class="set-row"><span><b>${esc(j.name)}</b> <span class="small">${money(j.rate)}/h · ${j.freq ? FREQ_N[j.freq] : '페이일 미설정'}</span><br>
            <span class="small">${o ? `${o.n}회 · ${r2(o.hrs)}시간` : '이 달 기록 없음'}${nx ? ` · 다음 ${+nx.slice(5, 7)}/${+nx.slice(8)} (${WD[parseD(nx).getDay()]}) <b class="due">${dday(nx)}</b>` : ''}</span></span>
            <span class="num"><b>${money(o?.net || 0)}</b></span></div>`; }).join('')}
        <div style="height:14px"></div>
      <div class="h2">이 달 수입</div>${list.length ? list.map(t => itemHTML(t).replace('<b>', `<b>${+t.date.slice(8)}일 · `)).join('') : '<div class="empty">수입 기록이 없어요. + 버튼 → 수입으로 송금 등 추가</div>'}</div>
    <div>${slipsListHTML(S.slipAll)}</div></div>
    <div class="card"><div class="h2">수입 등록</div>
      <button class="primary slipbtn" id="slipUp">페이슬립 PDF 올리기 <span class="small">여러 장 한 번에 · 수입·Super·Leave 자동 반영</span></button>
      <input type="file" id="slipFile" accept="application/pdf,.pdf" multiple hidden>
      <div class="small" style="margin:14px 0 6px">페이슬립이 없으면 시간으로 계산 · 시급 ${money(p.rate)}</div>
      <div class="filters" style="flex-wrap:wrap">${jobs.map(j => `<button class="chip ${j.id === p.id ? 'on' : ''}" data-job="${esc(j.id)}">${esc(j.name)}</button>`).join('')}<button class="chip" id="addJobGo">+ 직장</button></div>
      <div class="form-grid">
        <label style="grid-column:1/-1">지급일<input type="date" id="pDate" value="${payDraft.date}"></label>
        <label>평일 시간<input inputmode="decimal" id="pOrd" value="${payDraft.ord}" placeholder="0"></label>
        <label>토요일 시간 ×${p.satL}<input inputmode="decimal" id="pSat" value="${payDraft.sat}" placeholder="0"></label>
        <label>일요일 시간 ×${p.sunL}<input inputmode="decimal" id="pSun" value="${payDraft.sun}" placeholder="0"></label>
        <label>초과근무 ×${p.otL}<input inputmode="decimal" id="pOt" value="${payDraft.ot}" placeholder="0"></label>
        <label>PAYG (%)<input inputmode="decimal" id="pPayg" value="${payDraft.payg ?? r2(p.payg * 100)}" placeholder="0"></label>
        <label>Super (%)<input inputmode="decimal" id="pSup" value="${payDraft.sup ?? r2(p.super * 100)}" placeholder="12"></label>
      </div>
      ${lastSlip(p.id) ? `<button class="link" id="pLast" style="margin-top:8px">↺ 지난번 시간 불러오기 (${(() => { const l = lastSlip(p.id).pay; return ['평일 ' + l.ord, l.sat ? '토 ' + l.sat : '', l.sun ? '일 ' + l.sun : '', l.ot ? 'OT ' + l.ot : ''].filter(Boolean).join(' · '); })()})</button>` : ''}
      <div class="calc" id="pCalc"></div>
      <button class="btn primary" id="pSave">${esc(p.name)} 실수령액 저장</button>
      <div class="small" style="margin-top:8px">직장마다 시급·가산율·PAYG·Super를 따로 설정할 수 있어요 (설정 → 직장).</div>
    </div>
`;
  const ids = { ord: '#pOrd', sat: '#pSat', sun: '#pSun', ot: '#pOt' };
  const upd = () => {
    if (payDraft.date !== $('#pDate').value) payDraft.dateTouched = true;
    payDraft.date = $('#pDate').value; Object.entries(ids).forEach(([k, s]) => payDraft[k] = $(s).value);
    const h = Object.fromEntries(Object.keys(ids).map(k => [k, parseFloat(payDraft[k]) || 0]));
    const pgv = $('#pPayg').value, spv = $('#pSup').value;
    const pg = (parseFloat(pgv) || 0) / 100, sp = spv === '' ? p.super : (parseFloat(spv) || 0) / 100;
    const c = payCalc({ ...p, ...h, payg: pg, super: sp });
    $('#pCalc').innerHTML = `<span class="k">Gross</span><span class="v num">${money(c.gross)}</span>
      <span class="k">PAYG (${r2(pg * 100)}%)</span><span class="v num">−${money(c.tax)}</span>
      <span class="k">Super (${r2(sp * 100)}%, 별도)</span><span class="v num">${money(c.sup)}</span>
      <span class="k tot">Net</span><span class="v tot num">${money(c.net)}</span>`;
    return { h, c, pg, sp };
  };
  view.querySelectorAll('input').forEach(i => i.oninput = upd); upd();
  $('#pPayg').addEventListener('input', () => payDraft.payg = $('#pPayg').value); $('#pSup').addEventListener('input', () => payDraft.sup = $('#pSup').value);
  view.querySelectorAll('[data-job]').forEach(b => b.onclick = () => { payDraft.jobId = b.dataset.job; delete payDraft.payg; delete payDraft.sup; renderIncome(); });
  $('#pLast') && ($('#pLast').onclick = () => { const l = lastSlip(p.id).pay; Object.assign(payDraft, { ord: l.ord || '', sat: l.sat || '', sun: l.sun || '', ot: l.ot || '' }); renderIncome(); });
  $('#addJobGo').onclick = () => { S.tab = 'settings'; S.focusJobs = true; render(); };
  $('#slipUp').onclick = () => $('#slipFile').click();
  bindSlips();
  $('#slipFile').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importSlips(fs); };
  $('#pSave').onclick = async () => {
    const { h, c, pg, sp } = upd(); const savedDate = payDraft.date;
    if (!c.gross) return toast('근무 시간을 입력하세요');
    const nid = uid();
    await store.saveTx({ id: nid, ts: Date.now(), date: payDraft.date, kind: 'income', cat: p.name, src: 'AU', amount: c.net, memo: '',
      pay: { ...h, jobId: p.id, job: p.name, rate: p.rate, satL: p.satL, sunL: p.sunL, otL: p.otL, payg: pg, super: sp, basis: p.empType === 'perm' ? 'Part-time' : p.empType === 'casual' ? 'Casual' : '' } });
    // 바꾼 PAYG·Super %는 이 직장 기본값으로 기억
    if (pg !== p.payg || sp !== p.super) await store.saveSettings({ ...S.settings, jobs: getJobs().map(j => j.id === p.id ? { ...j, payg: pg, super: sp } : j) });
    Object.assign(payDraft, { ord: '', sat: '', sun: '', ot: '', dateTouched: false }); delete payDraft.payg; delete payDraft.sup;
    undoable(`${p.name} ${+payDraft.date.slice(5, 7)}/${+payDraft.date.slice(8)} 지급분 저장됨 ${money(c.net)}${ym(payDraft.date) !== S.month ? ` (${+payDraft.date.slice(5, 7)}월 수입으로 기록)` : ''}`, () => store.deleteTx(nid));
  };
  bindItems();
}

function renderSettings() {
  const s = S.settings, jobs = getJobs();
  const dowN = ['일', '월', '화', '수', '목', '금', '토'];
  view.innerHTML = `<div class="set-grid"><div class="set-col">
    <div class="card"><div class="h2">계정</div>
      <div class="set-row"><span>${store.mode === 'cloud' ? '구글 계정' : '저장 위치'}</span><span class="r">${esc(S.user?.email || S.user?.name || '')}</span></div>
      <div class="set-row"><span>모드</span><span class="r">${store.mode === 'cloud' ? '클라우드 동기화' : '로컬 (이 기기 브라우저에만)'}</span></div>
      ${store.mode === 'cloud' ? (store.encrypted ? `<div class="set-row"><span>암호화</span><span class="r">켜짐 (장부 비밀번호)</span></div>
        <p class="p">기록은 장부 비밀번호로 기기에서 암호화돼 저장돼요. 비밀번호를 잊으면 복구할 수 없으니 가끔 백업 파일을 저장해 두세요.</p>
        <div class="btns"><button class="outline" id="chPw">비밀번호 변경</button><button class="outline" id="lockDev">이 기기에서 잠그기</button></div>
        <button class="ghost btn" id="encOff" style="margin-top:4px">암호화 끄기</button>`
        : `<div class="set-row"><span>암호화</span><span class="r">꺼짐</span></div>
        <p class="p">지금은 기록이 암호화 없이 저장돼요. 다른 사람과 앱을 같이 쓰게 되면 암호화를 켜 두는 걸 추천해요 (관리자도 못 보게 됨).</p>
        <button class="outline btn" id="chPw">암호화 켜기 (장부 비밀번호 만들기)</button>`) + `
        <button class="outline btn" id="logout" style="margin-top:8px">로그아웃</button>` : '<p class="p">Firebase 설정값을 config.js에 넣으면 폰·PC 동기화 모드로 바뀌어요.</p>'}
    </div>
    <div class="card"><div class="h2">잔고 기준점</div>
      <p class="p">이 날짜의 시작 잔고를 기준으로 이후 모든 수입·지출을 더하고 빼서 잔고를 계산해요.</p>
      <div class="form-grid"><label>기준일<input type="date" id="sDate" value="${s.startDate}"></label>
      <label>시작 잔고 ($)<input inputmode="decimal" id="sBal" value="${s.startBalance}"></label></div>
    </div>
    <div class="card" id="jobsCard"><div class="h2">직장 <span class="label">주급 계산 기준</span></div>
      ${jobs.map((j, i) => `<div class="job-blk" data-jid="${esc(j.id)}">
        <div class="job-head"><input data-jf="name" value="${esc(j.name)}" aria-label="직장 이름">${jobs.length > 1 ? `<button class="ghost danger" style="margin:0" data-deljob="${esc(j.id)}">삭제</button>` : ''}</div>
        <div class="form-grid g3">
          <label>시급 ($)<input inputmode="decimal" data-jf="rate" value="${j.rate}"></label>
          <label>PAYG (%)<input inputmode="decimal" data-jf="payg" value="${r2(j.payg * 100)}"></label>
          <label>Super (%)<input inputmode="decimal" data-jf="super" value="${r2(j.super * 100)}"></label>
          <label>토요일 ×<input inputmode="decimal" data-jf="satL" value="${j.satL}"></label>
          <label>일요일 ×<input inputmode="decimal" data-jf="sunL" value="${j.sunL}"></label>
          <label>초과근무 ×<input inputmode="decimal" data-jf="otL" value="${j.otL}"></label>
          <label>페이 주기<select data-jf="freq"><option value="">미설정</option>${Object.entries(FREQ_N).map(([k, n]) => `<option value="${k}" ${j.freq === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          ${j.freq === 'monthly' ? `<label>페이일<select data-jf="payDom">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${(j.payDom || 1) === i + 1 ? 'selected' : ''}>${i + 1}일</option>`).join('')}</select></label>`
            : j.freq === 'weekly' ? `<label>페이 요일<select data-jf="payDow">${WD.map((d, i) => `<option value="${i}" ${(j.payDow ?? 4) === i ? 'selected' : ''}>${d}요일</option>`).join('')}</select></label>` : '<span></span>'}
          ${j.freq === 'fortnightly' ? `<label>최근 페이일<input type="date" data-jf="anchor" value="${j.anchor || ''}"></label>` : '<span></span>'}
        </div>${j.freq ? `<div class="small" style="margin-top:6px">${(() => { const n = payDate(j, 1); return n ? `다음 페이일 ${n} (${WD[parseD(n).getDay()]}) · ${dday(n)}` : '2주 주기는 최근 페이일을 하나 넣어 주세요'; })()}</div>` : ''}</div>`).join('')}
      <button class="outline btn" id="addJob" style="margin-top:12px">+ 직장 추가</button>
      <p class="p" style="margin-bottom:0">이미 저장된 주급은 저장 당시 시급으로 남아 있어요. 세금 면제 한도(tax-free threshold)는 보통 한 직장에서만 신청하니, 나머지 직장은 실제 페이슬립의 PAYG 비율에 맞춰 넣어 주세요.</p>
    </div>
    </div><div class="set-col"><div class="card"><div class="h2">반복 고정비 <span class="label">날짜가 되면 자동 등록</span></div>
      ${(s.recurring || []).map(r => `<div class="set-row"><span><b>${esc(r.cat)}</b> ${money(r.amount)}${r.memo ? ' · ' + esc(r.memo) : ''}<br><span class="small">${r.freq === 'weekly' ? `매주 ${dowN[r.dow]}요일` : r.freq === 'fortnightly' ? `2주마다 ${dowN[parseD(r.next).getDay()]}요일` : `매월 ${r.dom}일`} · 다음 ${r.next}</span></span>
        <button class="ghost danger" style="margin:0" data-delrec="${r.id}">삭제</button></div>`).join('') || '<div class="empty" style="padding:8px">없음</div>'}
      <div class="form-grid" style="margin-top:10px">
        <label>항목<select id="rCat">${s.fixedCats.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
        <label>금액 ($)<input inputmode="decimal" id="rAmt" placeholder="290"></label>
        <label>주기<select id="rFreq"><option value="weekly">매주</option><option value="fortnightly">2주마다</option><option value="monthly">매월</option></select></label>
        <label id="rWhenL">요일<select id="rWhen">${dowN.map((d, i) => `<option value="${i}" ${i === 1 ? 'selected' : ''}>${d}요일</option>`).join('')}</select></label>
        <label style="grid-column:1/-1">메모 (선택)<input id="rMemo" placeholder="예: Electricity"></label>
      </div>
      <button class="outline btn" id="rAdd" style="margin-top:10px">반복 고정비 추가</button>
    </div>
    <div class="card"><div class="h2">카테고리</div>
      <label class="fld">생활비 (쉼표로 구분)<input id="cats" value="${esc(s.categories.join(', '))}"></label>
      <label class="fld" style="margin-top:10px">고정비 (쉼표로 구분)<input id="fcats" value="${esc(s.fixedCats.join(', '))}"></label>
      <p class="p" style="margin-bottom:0">이름을 바꿔도 이미 기록된 내역의 카테고리는 그대로예요. 설정은 입력하면 자동 저장돼요.</p>
    </div>

    <div class="card"><div class="h2">카테고리 월 예산 <span class="label">비워 두면 예산 없음</span></div>
      <div class="form-grid">${s.categories.map(c => `<label>${esc(c)} ($)<input inputmode="decimal" data-bud="${esc(c)}" value="${(s.budgets || {})[c] ?? ''}" placeholder="없음"></label>`).join('')}</div>
      <p class="p" style="margin-bottom:0">홈 화면에 사용량/예산 막대와 '오늘까지 적정 사용량' 표시가 나와요.</p>
    </div>
    <div class="card"><div class="h2">백업 · 복원</div>
      <p class="p">백업 파일(.json)을 저장해 두면 언제든 복원하거나 다른 기기·계정으로 옮길 수 있어요.</p>
      <div class="btns"><button class="outline" id="exp">백업 저장</button><button class="outline" id="csv">CSV 내보내기</button></div>
      <div class="btns" style="margin-top:8px"><button class="outline" id="imp">백업 불러오기</button></div>
      <input type="file" id="impFile" accept=".json,application/json" hidden>
      <button class="ghost danger btn" id="wipe" style="margin-top:12px">전체 데이터 삭제</button>
    </div>
    </div></div><p class="small" style="text-align:center;margin:12px 0">기록 ${S.tx.length}건 · 앱 버전 ${APP_VERSION}</p>`;
  const v = id => $(id).value;
  $('#rFreq').onchange = () => {
    const w = v('#rFreq') === 'weekly';
    if (v('#rFreq') === 'fortnightly') {
      $('#rWhenL').innerHTML = `다음 날짜<input type="date" id="rWhen" value="${todayStr()}"><span class="small" id="rWhenP"></span>`;
      const pv = () => { const x = v('#rWhen'); $('#rWhenP').textContent = x ? `→ ${x.slice(0, 4)}년 ${+x.slice(5, 7)}월 ${+x.slice(8)}일 (${WD[parseD(x).getDay()]})부터 2주마다` : ''; };
      $('#rWhen').oninput = pv; $('#rWhen').onchange = pv; pv(); return; }
    $('#rWhenL').innerHTML = w ? `요일<select id="rWhen">${dowN.map((d, i) => `<option value="${i}" ${i === 1 ? 'selected' : ''}>${d}요일</option>`).join('')}</select>`
      : `날짜<select id="rWhen">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}일</option>`).join('')}</select>`;
  };
  $('#rAdd').onclick = async () => {
    const amt = evalAmt(v('#rAmt')); if (!amt) return toast('금액을 입력하세요');
    const freq = v('#rFreq'), when = +v('#rWhen'), t = parseD(todayStr());
    let next;
    if (freq === 'fortnightly') { next = v('#rWhen'); if (!next || next < '2000') return toast('다음 날짜를 확인해 주세요'); if (next < todayStr()) { let d = next; while (d < todayStr()) d = nextDate({ freq }, d); next = d; } }
    else if (freq === 'weekly') { const d = new Date(t); d.setDate(d.getDate() + ((when - d.getDay() + 7) % 7)); next = dstr(d); }
    else { const dim = daysInMonth(ym(todayStr())); let d = new Date(t.getFullYear(), t.getMonth(), Math.min(when, dim)); if (d < t) { d = new Date(t.getFullYear(), t.getMonth() + 1, 1); d.setDate(Math.min(when, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); } next = dstr(d); }
    const r = { id: uid(), cat: v('#rCat'), amount: amt, memo: v('#rMemo').trim(), freq, next, ...(freq === 'weekly' ? { dow: when } : freq === 'fortnightly' ? { dow: parseD(next).getDay() } : { dom: when }) };
    await store.saveSettings({ ...S.settings, recurring: [...(S.settings.recurring || []), r] }); toast(`추가됨 · 다음 등록일 ${+next.slice(5, 7)}월 ${+next.slice(8)}일 (${WD[parseD(next).getDay()]})`, 4000);
  };
  view.querySelectorAll('[data-delrec]').forEach(b => b.onclick = async () => {
    if (!confirm('이 반복 고정비를 삭제할까요? (이미 등록된 내역은 남아요)')) return;
    await store.saveSettings({ ...S.settings, recurring: S.settings.recurring.filter(r => r.id !== b.dataset.delrec) });
  });
  const autoSave = async () => {
    const num = (id, d) => { const x = parseFloat(v(id)); return isNaN(x) ? d : x; };
    const split = x => x.split(',').map(z => z.trim()).filter(Boolean);
    const ns = { ...S.settings, startDate: v('#sDate') || s.startDate, startBalance: num('#sBal', 0),
      jobs: readJobs(),
      categories: split(v('#cats')), fixedCats: split(v('#fcats')) };
    if (!ns.categories.length || !ns.fixedCats.length) return toast('카테고리를 하나 이상 넣어 주세요');
    await store.saveSettings(ns); toast('설정 저장됨', 1200);
  };
  const readJobs = () => [...view.querySelectorAll('.job-blk')].map(b => {
    const old = jobs.find(j => j.id === b.dataset.jid) || JOB_DEFAULT;
    const f = k => { const x = parseFloat(b.querySelector(`[data-jf="${k}"]`).value); return isNaN(x) ? null : x; };
    return { ...old, id: b.dataset.jid, name: b.querySelector('[data-jf="name"]').value.trim() || old.name || '직장',
      rate: f('rate') ?? old.rate, payg: (f('payg') ?? old.payg * 100) / 100, super: (f('super') ?? old.super * 100) / 100,
      satL: f('satL') ?? old.satL, sunL: f('sunL') ?? old.sunL, otL: f('otL') ?? old.otL,
      freq: b.querySelector('[data-jf="freq"]').value || null,
      payDow: b.querySelector('[data-jf="payDow"]') ? +b.querySelector('[data-jf="payDow"]').value : (old.payDow ?? (b.querySelector('[data-jf="anchor"]')?.value ? parseD(b.querySelector('[data-jf="anchor"]').value).getDay() : 4)),
      payDom: b.querySelector('[data-jf="payDom"]') ? +b.querySelector('[data-jf="payDom"]').value : (old.payDom ?? 1),
      anchor: b.querySelector('[data-jf="anchor"]') ? (b.querySelector('[data-jf="anchor"]').value || null) : (old.anchor ?? null) };
  });
  ['#sDate', '#sBal', '#cats', '#fcats'].forEach(id => $(id).onchange = autoSave);
  view.querySelectorAll('[data-bud]').forEach(i => i.onchange = async () => {
    const budgets = {}; view.querySelectorAll('[data-bud]').forEach(x => { const n = evalAmt(x.value); if (n > 0) budgets[x.dataset.bud] = n; });
    await store.saveSettings({ ...S.settings, budgets }); toast('예산 저장됨', 1200);
  });
  view.querySelectorAll('[data-jf]').forEach(i => i.onchange = autoSave);
  $('#addJob').onclick = async () => {
    const id = 'j' + uid();
    await store.saveSettings({ ...S.settings, jobs: [...readJobs(), { id, name: `Job ${jobs.length + 1}`, ...JOB_DEFAULT }] });
    toast('직장 추가됨 · 이름과 시급을 바꿔 주세요');
    setTimeout(() => view.querySelector(`[data-jid="${id}"] [data-jf="name"]`)?.select(), 50);
  };
  view.querySelectorAll('[data-deljob]').forEach(b => b.onclick = async () => {
    if (!confirm('이 직장을 삭제할까요? (이미 저장된 주급 기록은 남아요)')) return;
    await store.saveSettings({ ...S.settings, jobs: readJobs().filter(j => j.id !== b.dataset.deljob) });
  });
  if (S.focusJobs) { S.focusJobs = false; $('#jobsCard').scrollIntoView({ block: 'start' }); }
  $('#logout') && ($('#logout').onclick = () => store.logout());
  $('#lockDev') && ($('#lockDev').onclick = async () => { if (confirm('이 기기에서 기억한 장부 비밀번호를 지우고 로그아웃할까요?\n다음에 열 때 비밀번호를 다시 입력해야 해요.')) await store.lockDevice(); });
  $('#encOff') && ($('#encOff').onclick = async () => {
    if (!confirm('암호화를 끌까요? 모든 기록을 암호화 없이 다시 저장해요.\nFirebase 관리자가 내용을 볼 수 있게 돼요.')) return;
    toast('다시 저장하는 중…', 20000);
    try { await store.changePassword(null, S.settings); toast('암호화를 껐어요'); render(); } catch (e) { toast('실패: ' + (e.code || e.message), 5000); }
  });
  $('#chPw') && ($('#chPw').onclick = async () => {
    if (!store.encrypted && !confirm('암호화를 켜면 장부 비밀번호가 필요하고, 잊으면 아무도 복구할 수 없어요. 계속할까요?')) return;
    const a = prompt('새 장부 비밀번호 (8자 이상)'); if (!a) return;
    if (a.length < 8) return toast('8자 이상으로 정해 주세요');
    if (prompt('새 비밀번호를 한 번 더 입력하세요') !== a) return toast('두 비밀번호가 달라요');
    toast('다시 암호화하는 중…', 20000);
    const was = store.encrypted;
    try { await store.changePassword(a, S.settings); toast(was ? '비밀번호를 바꿨어요. 다른 기기에서는 새 비밀번호로 다시 열어야 해요' : '암호화를 켰어요. 다른 기기에서는 비밀번호를 입력해야 해요', 4000); render(); }
    catch (e) { toast('변경 실패: ' + (e.code || e.message), 5000); }
  });
  $('#exp').onclick = () => download(`MyFinance_backup_${todayStr()}.json`, JSON.stringify({ version: 1, settings: s, transactions: S.tx }, null, 1), 'application/json');
  $('#csv').onclick = () => {
    const rows = [['date', 'kind', 'category', 'amount', 'source', 'memo'], ...[...S.tx].sort((a, b) => a.date.localeCompare(b.date)).map(t => [t.date, t.kind, t.cat, t.amount, t.src || '', t.memo || ''])];
    download(`MyFinance_${todayStr()}.csv`, '﻿' + rows.map(r => r.map(x => /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : x).join(',')).join('\n'), 'text/csv');
  };
  $('#imp').onclick = () => $('#impFile').click();
  $('#impFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!Array.isArray(d.transactions) || !d.settings) throw new Error('형식이 맞지 않아요');
      if (!confirm(`${d.transactions.length}건을 불러올까요?\n같은 기록은 덮어쓰고, 설정도 백업 파일 것으로 바뀌어요.`)) return;
      toast('불러오는 중…', 10000);
      await store.saveMany(d.transactions.map(t => ({ ...t, amount: +t.amount })));
      await store.saveSettings(normalizeSettings(d.settings));
      S.pendingRender = false; render();
      toast(`${d.transactions.length}건 불러옴`);
    } catch (err) { toast('불러오기 실패: ' + err.message, 4000); }
    e.target.value = '';
  };
  $('#wipe').onclick = async () => {
    if (prompt('모든 기록과 설정을 지웁니다. 계속하려면 "삭제"를 입력하세요') !== '삭제') return;
    await store.wipe(S.tx); toast('전체 삭제됨');
  };
}
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ───────────── add / edit sheet ───────────── */
function catsFor(kind) { return kind === 'income' ? ['AU', 'KR'] : kind === 'fixed' ? S.settings.fixedCats : kind === 'special' ? [...new Set([...S.settings.categories, ...SPECIAL_EXTRA])] : S.settings.categories; }
function drawChips() {
  const list = catsFor(S.kind); if (!list.includes(S.cat)) S.cat = null;
  $('#catChips').innerHTML = list.map(c => `<button class="chip ${S.cat === c ? 'on' : ''}" data-c="${esc(c)}" style="${S.cat === c && S.kind !== 'income' ? `background:${colorOf(c)};color:#fff` : ''}">${esc(c)}</button>`).join('');
  $('#catChips').querySelectorAll('[data-c]').forEach(b => b.onclick = () => { S.cat = b.dataset.c; drawChips(); });
  document.querySelectorAll('#kindSeg button').forEach(b => b.classList.toggle('on', b.dataset.kind === S.kind));
  $('#tripRow').hidden = S.kind !== 'special';
  if (S.kind === 'special' && !$('#trip').value) $('#trip').value = lastTrip();
  $('#tripList2').innerHTML = tripNames().map(n => `<option value="${esc(n)}">`).join('');
}
function updSum() { const v = $('#amt').value, x = evalAmt(v); $('#amtSum').innerHTML = /[+-]/.test(v.replace(/^-/, '')) ? (x === null ? '계산할 수 없는 식' : `= ${money(x)}`) : '&nbsp;'; }
function openSheet(t, pre = {}) {
  S.editing = t || null;
  S.kind = t?.kind || pre.kind || 'expense';
  S.cat = t ? (t.kind === 'income' ? (t.src || 'AU') : t.cat) : (pre.cat || null);
  $('#amt').value = t ? (t.expr || t.amount) : '';
  $('#date').value = t?.date || pre.date || (S.month === ym(todayStr()) ? todayStr() : S.month + '-01');
  $('#memo').value = t?.memo || '';
  $('#trip').value = t?.trip || '';
  $('#delBtn').hidden = !t; $('#dupBtn').hidden = !t;
  $('#favBox').innerHTML = t ? '' : favHTML();
  $('#favBox').querySelectorAll('[data-fav]').forEach(b => b.onclick = async () => { const d = $('#date').value; closeSheet(); await addFav(b, d); });
  $('#kindSeg').style.display = t?.pay ? 'none' : '';
  drawChips(); updSum();
  $('#favBox').hidden = S.kind !== 'expense' || !!pre.cat;
  $('#sheet').hidden = false;
  if (!t) setTimeout(() => $('#amt').focus(), 60);
}
function closeSheet() { $('#sheet').hidden = true; S.editing = null; }
async function saveSheet() {
  const raw = $('#amt').value, amt = evalAmt(raw);
  if (amt === null || amt === 0) return toast('금액을 확인해 주세요');
  if (!S.cat) return toast('카테고리를 골라 주세요');
  const date = $('#date').value || todayStr(), memo = $('#memo').value.trim();
  const prev = S.editing ? structuredClone(S.editing) : null;
  const base = S.editing || { id: uid(), ts: Date.now() };
  const t = { ...base, date, kind: S.kind, amount: amt, memo };
  if (/[+]|.-/.test(raw.replace(/\s/g, ''))) t.expr = raw.replace(/\s/g, ''); else delete t.expr;
  if (S.kind === 'income') { t.src = S.cat; t.cat = t.pay ? t.cat : (S.cat === 'KR' ? 'KR 송금' : 'AU 수입'); }
  else { t.cat = S.cat; delete t.src; delete t.pay; }
  if (S.kind === 'special') { t.trip = $('#trip').value.trim() || '기타 특별 지출'; } else delete t.trip;
  closeSheet();
  await store.saveTx(t);
  if (ym(date) !== S.month) { S.month = ym(date); render(); }
  undoable(`${prev ? '수정' : '저장'}됨 · ${t.cat} ${money(amt)}`, () => prev ? store.saveTx(prev) : store.deleteTx(t.id));
}

/* ───────────── boot ───────────── */
function bindChrome() {
  document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => { S.tab = b.dataset.tab; try { localStorage.setItem('fin-tab', S.tab); } catch {} render(); window.scrollTo(0, 0); });
  try { const t = localStorage.getItem('fin-tab'); if (t && document.querySelector(`.tabs [data-tab="${t}"]`)) S.tab = t; else if (wide()) S.tab = 'sheet'; } catch { if (wide()) S.tab = 'sheet'; }
  $('#prevM').onclick = () => { S.month = addMonths(S.month, -1); render(); };
  $('#nextM').onclick = () => { S.month = addMonths(S.month, 1); render(); };
  $('#fab').onclick = () => openSheet();
  $('#sideAdd').onclick = () => openSheet();
  $('#todayM').onclick = () => { S.month = ym(todayStr()); render(); };
  mq.addEventListener('change', render);
  view.addEventListener('focusout', () => setTimeout(() => {
    if (S.pendingRender && !view.contains(document.activeElement)) { S.pendingRender = false; render(); }
  }, 0));
  document.addEventListener('keydown', e => {
    const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName) || !$('#sheet').hidden;
    if (typing || e.ctrlKey || e.metaKey || e.altKey || !S.ready) return;
    if (e.key === 'n' || e.key === 'N' || e.key === 'ㅜ') { e.preventDefault(); openSheet(); }
    else if (e.key === 'ArrowLeft' && S.tab !== 'settings') { S.month = addMonths(S.month, -1); render(); }
    else if (e.key === 'ArrowRight' && S.tab !== 'settings') { S.month = addMonths(S.month, 1); render(); }
  });
  document.querySelectorAll('[data-close]').forEach(b => b.onclick = closeSheet);
  document.querySelectorAll('#kindSeg button').forEach(b => b.onclick = () => { S.kind = b.dataset.kind; S.cat = null; drawChips(); $('#favBox').hidden = S.kind !== 'expense' || !!S.editing; });
  $('#amt').oninput = updSum;
  $('#amt').onkeydown = e => { if (e.key === 'Enter') saveSheet(); };
  $('#saveBtn').onclick = saveSheet;
  $('#delBtn').onclick = async () => { if (!S.editing) return; const old = structuredClone(S.editing); closeSheet(); await store.deleteTx(old.id); undoable(`삭제됨 · ${old.cat} ${money(old.amount)}`, () => store.saveTx(old)); };
  $('#dupBtn').onclick = async () => {
    if (!S.editing) return; const t = { ...structuredClone(S.editing), id: uid(), ts: Date.now(), date: todayStr() }; delete t.auto;
    closeSheet(); await store.saveTx(t); if (S.month !== ym(t.date)) { S.month = ym(t.date); render(); }
    undoable(`오늘 날짜로 복제됨 · ${t.cat} ${money(t.amount)}`, () => store.deleteTx(t.id));
  };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });
  // 빈 곳을 옆으로 밀면 달 이동. 표처럼 옆으로 스크롤되는 곳·입력칸에서 시작하면 무시
  const hScroll = el => { for (; el && el !== view; el = el.parentElement) { if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(el.tagName)) return true; if (el.scrollWidth > el.clientWidth + 2 && /(auto|scroll)/.test(getComputedStyle(el).overflowX)) return true; } return false; };
  let t0 = null; view.addEventListener('touchstart', e => { const t = e.touches[0]; t0 = e.touches.length > 1 || hScroll(e.target) ? null : { x: t.clientX, y: t.clientY }; }, { passive: true });
  view.addEventListener('touchend', e => { if (!t0 || S.tab === 'settings' || S.tab === 'super') return; const t = e.changedTouches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y; t0 = null;
    if (Math.abs(dx) > 90 && Math.abs(dx) > Math.abs(dy) * 2.5) { S.month = addMonths(S.month, dx < 0 ? 1 : -1); render(); } }, { passive: true });
  window.addEventListener('online', () => store?.mode === 'cloud' && setSync('ok'));
  window.addEventListener('offline', () => store?.mode === 'cloud' && setSync('off'));
}

let recurringRan = false;
function onData(d) {
  S.settings = normalizeSettings(d.settings);
  // 1회성: 기존 사용자 고정비에 Gym 추가
  if (d.settings && !(d.settings.migrated || []).includes('gym')) {
    const ns = { ...S.settings, migrated: [...(d.settings.migrated || []), 'gym'] };
    if (!ns.fixedCats.includes('Gym')) ns.fixedCats = [...ns.fixedCats, 'Gym'];
    S.settings = ns; store.saveSettings(ns);
  }
  S.tx = d.tx; S.user = d.user; S.ready = true;
  const due = (S.settings.recurring || []).some(r => r.next && r.next <= todayStr());
  if (due && !recurringRan) { recurringRan = true; runRecurring().finally(() => recurringRan = false); }
  if (d.fresh && !onData.welcomed) { onData.welcomed = true; S.tab = 'settings'; toast('처음이에요! 잔고 기준점과 카테고리를 먼저 정해 주세요', 4000); }
  if (!$('#sheet').hidden) return; // don't redraw under open sheet inputs
  const ae = document.activeElement;
  if (ae && view.contains(ae) && ae.tagName === 'INPUT' && ae.type !== 'file' && ae.value) { S.pendingRender = true; return; } // 입력 중이면 화면을 덮어쓰지 않음
  render();
}

/** 장부 비밀번호 화면. mode: 'create' | 'unlock' */
function askPassword(mode, err = '') {
  S.ready = false; render();
  return new Promise(resolve => {
    const create = mode === 'create';
    view.innerHTML = `<form class="login lock" id="lockForm" autocomplete="off">
      <h2>${create ? '장부 비밀번호 만들기' : '장부 잠금 해제'}</h2>
      <p>${create ? '기록은 이 비밀번호로 <b>기기에서 암호화된 뒤</b> 저장돼요.<br>앱 관리자를 포함해 누구도 내용을 볼 수 없어요.' : `${esc(S.user?.email || '')}<br>이 기기에서 처음 열거나 잠근 뒤라 비밀번호가 필요해요.`}</p>
      <input type="password" id="pw1" placeholder="장부 비밀번호 (8자 이상)" autocomplete="${create ? 'new-password' : 'current-password'}">
      ${create ? '<input type="password" id="pw2" placeholder="한 번 더 입력" autocomplete="new-password">' : ''}
      ${create ? '<label class="agree"><input type="checkbox" id="pwOk"><span>비밀번호를 잊으면 <b>아무도 복구할 수 없다</b>는 걸 이해했어요</span></label>' : ''}
      <div class="lock-err" id="pwErr">${esc(err)}</div>
      <button class="btn primary" type="submit" id="pwGo">${create ? '만들고 시작하기' : '열기'}</button>
      <div class="lock-links"><button type="button" class="link" id="pwOut">다른 계정으로 로그인</button>
      ${create ? '' : '<button type="button" class="link danger-link" id="pwReset">비밀번호를 잊었어요</button>'}</div>
      ${create ? `<div class="plain-box"><button type="button" class="outline btn" id="pwPlain">비밀번호 없이 시작 (암호화 안 함)</button>
        <p class="small">혼자 쓸 때 편해요. 대신 Firebase 프로젝트 관리자는 내용을 볼 수 있어요. 나중에 설정에서 언제든 암호화를 켤 수 있어요.</p></div>` : ''}
    </form>`;
    setTimeout(() => $('#pw1')?.focus(), 50);
    $('#lockForm').onsubmit = e => {
      e.preventDefault();
      const a = $('#pw1').value;
      if (create) {
        if (a.length < 8) return $('#pwErr').textContent = '8자 이상으로 정해 주세요';
        if (a !== $('#pw2').value) return $('#pwErr').textContent = '두 비밀번호가 달라요';
        if (!$('#pwOk').checked) return $('#pwErr').textContent = '안내를 확인하고 체크해 주세요';
      } else if (!a) return;
      $('#pwGo').disabled = true; $('#pwGo').textContent = '확인 중…';
      resolve(a);
    };
    $('#pwOut').onclick = () => resolve({ logout: true });
    $('#pwPlain') && ($('#pwPlain').onclick = () => resolve({ plain: true }));
    $('#pwReset') && ($('#pwReset').onclick = () => {
      if (prompt('암호화된 데이터는 비밀번호 없이 복구할 수 없어요.\n이 계정의 모든 기록을 지우고 새로 시작하려면 "초기화"를 입력하세요.\n(백업 파일이 있다면 새로 시작한 뒤 불러올 수 있어요)') === '초기화') resolve({ reset: true });
    });
  });
}

function showLogin() {
  S.ready = false; render();
  view.innerHTML = `<div class="login"><h2>My Finance</h2><p>구글 계정으로 로그인하면<br>폰과 PC에서 같은 장부를 쓸 수 있어요.</p>
    <button class="btn primary" id="loginBtn">Google로 로그인</button>
    <p class="small" style="margin-top:16px">기록은 로그인한 본인만 볼 수 있어요.</p></div>`;
  $('#loginBtn').onclick = () => store.login();
}

async function boot() {
  bindChrome();
  view.innerHTML = '<div class="empty">불러오는 중…</div>';
  if (firebaseConfig) {
    store = new FireStore(firebaseConfig, { defaults: DEFAULT_SETTINGS, toast, setSync, askPassword });
    try {
      await store.start(onData, user => { if (!user) { recurringRan = false; showLogin(); } else view.innerHTML = '<div class="empty">장부 불러오는 중…</div>'; });
    } catch (e) { view.innerHTML = `<div class="empty">Firebase 연결 실패<br><span class="small">${esc(e.message)}</span></div>`; }
  } else {
    store = new LocalStore(); setSync('local'); await store.start(onData);
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
