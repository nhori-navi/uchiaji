/* うちあじ — 家の料理の記録  版 2 */
'use strict';

const APP_VERSION = '2';
const DB_NAME = 'uchiaji';           // IndexedDB の名前（ほかのアプリと分ける）
const DB_VER = 1;
const LS = {                          // localStorage のキーは必ず uchiaji_ で始める
  lastExport: 'uchiaji_lastExport',
  stepMode: 'uchiaji_stepMode',
  sort: 'uchiaji_sort'
};
const TASHIKASA = ['母に聞いて確かめた', '自分の記憶で書いた', 'まだ分からない所がある'];
const SEASONS = ['春', '夏', '秋', '冬', '通年'];
const REMIND_DAYS = 14;

/* ---------- 小道具 ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function nl2br(s) { return esc(s).replace(/\n/g, '<br>'); }
function newId(p) { return (p || 'r') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function pad2(n) { return String(n).padStart(2, '0'); }
function ymd(d) { d = d ? new Date(d) : new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function norm(s) {           // 検索用：全角半角・大文字小文字・カタカナ→ひらがな をそろえる
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
}
function splitTags(s) { return String(s || '').split(/[、,，\s\/／・]+/).map(t => t.trim()).filter(Boolean); }
function toast(msg) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------- IndexedDB ---------- */
let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('recipes')) d.createObjectStore('recipes', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbPromise;
}
function reqP(q) { return new Promise((res, rej) => { q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function idbAll(store) { const d = await db(); return reqP(d.transaction(store).objectStore(store).getAll()); }
async function idbGet(store, id) { const d = await db(); return reqP(d.transaction(store).objectStore(store).get(id)); }
async function idbWrite(store, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, 'readwrite');
    fn(t.objectStore(store));
    t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const idbPut = (store, v) => idbWrite(store, s => s.put(v));
const idbPutMany = (store, arr) => idbWrite(store, s => arr.forEach(v => s.put(v)));
const idbDel = (store, id) => idbWrite(store, s => s.delete(id));
const idbClear = store => idbWrite(store, s => s.clear());

/* 使われていない写真を消す */
async function cleanPhotos() {
  const recipes = await idbAll('recipes');
  const used = new Set();
  recipes.forEach(r => {
    (r.photos || []).forEach(id => used.add(id));
    (r.steps || []).forEach(s => { if (s.photo) used.add(s.photo); });
  });
  const d = await db();
  const keys = await reqP(d.transaction('photos').objectStore('photos').getAllKeys());
  const del = keys.filter(k => !used.has(k));
  if (del.length) await idbWrite('photos', s => del.forEach(k => s.delete(k)));
}

/* ---------- 写真 ---------- */
async function loadBitmap(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) {
    return new Promise((res, rej) => {
      const img = new Image(); const u = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(u); res(img); };
      img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('画像を読めませんでした')); };
      img.src = u;
    });
  }
}
function resizeTo(src, max, q) {
  const w = src.width, h = src.height, sc = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * sc); c.height = Math.round(h * sc);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(b => r(b), 'image/jpeg', q));
}
async function makePhoto(file) {
  const bmp = await loadBitmap(file);
  const blob = await resizeTo(bmp, 1600, 0.85);   // 長いほうの辺を1600pxに
  const thumb = await resizeTo(bmp, 360, 0.8);    // 一覧用の小さい写真
  const rec = { id: newId('p'), blob, thumb, createdAt: Date.now() };
  await idbPut('photos', rec);
  return rec.id;
}
const urlCache = new Map();
async function photoURL(id, kind) {
  const k = id + ':' + kind;
  if (urlCache.has(k)) return urlCache.get(k);
  const p = await idbGet('photos', id);
  if (!p) return '';
  const u = URL.createObjectURL(kind === 'thumb' ? (p.thumb || p.blob) : p.blob);
  urlCache.set(k, u);
  return u;
}
function hydratePhotos(root) {
  $$('img[data-pid]', root).forEach(async img => {
    const u = await photoURL(img.dataset.pid, img.dataset.kind || 'thumb');
    if (u) img.src = u; else img.remove();
  });
}
function showPhoto(id) {
  const dlg = $('#dlg');
  dlg.className = 'photo-dlg';
  dlg.innerHTML = `<img data-pid="${esc(id)}" data-kind="big" alt=""><button class="btn" data-close>閉じる</button>`;
  hydratePhotos(dlg);
  dlg.onclick = () => dlg.close();
  dlg.showModal();
}

/* ---------- テンプレート（決まった書き方の文章） ---------- */
const KEYMAP = {
  '料理名': 'name', 'よみ': 'yomi', '読み': 'yomi', 'よみがな': 'yomi',
  '家での呼び方': 'yobina', '呼び方': 'yobina',
  'だれの料理': 'dare', '誰の料理': 'dare',
  '出典': 'shutten',
  '季節・行事': 'tags', '季節': 'tags', '行事': 'tags', '季節と行事': 'tags',
  '材料': 'ing', '手順': 'steps', '作り方': 'steps',
  '母の言葉・思い出': 'omoide', '母の言葉': 'omoide', '思い出': 'omoide', 'メモ': 'omoide',
  '確かさ': 'tashikasa', '状態': 'status', '作った記録': 'cooked', '記録した日': 'created'
};
const isSepLine = l => /^[\s　]*[―─━\-=＝_＿~〜]{3,}[\s　]*$/.test(l);

function parseIngLine(line) {
  let s = String(line).trim().replace(/^[・\-*●○◯]\s*/, '');
  if (!s) return null;
  let meyasu = '', keisoku = '';
  s = s.replace(/[（(]\s*目安[\s:：]*([^）)]*)[）)]/g, (_, v) => { meyasu = v.trim(); return ''; });
  s = s.replace(/[（(]\s*計測[\s:：]*([^）)]*)[）)]/g, (_, v) => { keisoku = v.trim(); return ''; });
  s = s.trim();
  const m = s.match(/^(\S+?)\s+(.+)$/);       // \s は全角スペースも含む
  return m ? { name: m[1], amount: m[2].trim(), meyasu, keisoku } : { name: s, amount: '', meyasu, keisoku };
}
function parseSteps(lines) {
  const steps = [];
  for (const raw of lines) {
    let s = String(raw).trim();
    if (!s) continue;
    if (/^[※＊*]/.test(s)) {
      const tip = s.replace(/^[※＊*]\s*/, '');
      if (!steps.length) steps.push({ text: '', tips: [] });
      if (tip) steps[steps.length - 1].tips.push(tip);
      continue;
    }
    s = s.replace(/^(?:[0-9０-９]+[\.．、)）:：]|[（(][0-9０-９]+[）)]|[①-⑳])\s*/, '');
    steps.push({ text: s, tips: [] });
  }
  return steps;
}
function ingToLine(i) {
  let s = i.name + (i.amount ? '　' + i.amount : '');
  if (i.meyasu) s += '（目安 ' + i.meyasu + '）';
  if (i.keisoku) s += '（計測 ' + i.keisoku + '）';
  return s;
}
function stepsToLines(steps) {
  const out = [];
  (steps || []).forEach(s => { if (s.text) out.push(s.text); (s.tips || []).forEach(t => out.push('※' + t)); });
  return out.join('\n');
}
function parseTashikasa(s) {
  if (!s) return '';
  if (/分から|未確認/.test(s)) return TASHIKASA[2];
  if (/記憶/.test(s)) return TASHIKASA[1];
  if (/確か/.test(s)) return TASHIKASA[0];
  return '';
}
function normDate(s) {
  const m = String(s || '').normalize('NFKC').match(/(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})/);
  return m ? m[1] + '-' + pad2(m[2]) + '-' + pad2(m[3]) : '';
}
function parseTemplate(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const items = []; let cur = null, key = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const m = line.match(/^\s*【([^】]+)】\s*(.*)$/);
    if (m) {
      const k = KEYMAP[m[1].trim()];
      if (k === 'name') { cur = {}; items.push(cur); }
      if (!cur) { key = null; continue; }
      key = k || null;
      if (key) { cur[key] = cur[key] || []; if (m[2].trim()) cur[key].push(m[2]); }
      continue;
    }
    if (!cur || !key || isSepLine(line)) continue;
    cur[key].push(line);
  }
  const text1 = a => (a || []).join('\n').trim();
  const one = a => (a || []).map(s => s.trim()).filter(Boolean).join(' ');
  return items.map(f => {
    const cooked = (f.cooked || []).map(l => {
      const m = l.trim().normalize('NFKC').match(/^(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2})\s*(.*)$/);
      return m ? { date: normDate(m[1]), memo: m[2].trim() } : null;
    }).filter(Boolean);
    return {
      name: one(f.name) || '（名前なし）',
      yomi: one(f.yomi), yobina: one(f.yobina), dare: one(f.dare), shutten: one(f.shutten),
      tags: splitTags((f.tags || []).join('、')),
      ingredients: (f.ing || []).map(parseIngLine).filter(Boolean),
      steps: parseSteps(f.steps || []),
      omoide: text1(f.omoide),
      tashikasa: parseTashikasa(one(f.tashikasa)),
      status: /下書/.test(one(f.status)) ? 'draft' : 'done',
      cooked,
      created: normDate(one(f.created))
    };
  });
}
function formatRecipe(r, full) {
  const L = [];
  const add = (k, v) => { if (v) L.push('【' + k + '】' + v); };
  L.push('【料理名】' + r.name);
  add('よみ', r.yomi); add('家での呼び方', r.yobina); add('だれの料理', r.dare); add('出典', r.shutten);
  add('季節・行事', (r.tags || []).join('、'));
  if ((r.ingredients || []).length) { L.push('【材料】'); r.ingredients.forEach(i => L.push(ingToLine(i))); }
  if ((r.steps || []).length) { L.push('【手順】'); L.push(stepsToLines(r.steps)); }
  if (r.omoide) { L.push('【母の言葉・思い出】'); L.push(r.omoide); }
  add('確かさ', r.tashikasa);
  if (full) {
    add('状態', r.status === 'draft' ? '下書き' : '清書済み');
    if ((r.cooked || []).length) { L.push('【作った記録】'); r.cooked.forEach(c => L.push(c.date + ' ' + (c.memo || ''))); }
    add('記録した日', r.createdAt ? ymd(r.createdAt) : '');
  }
  return L.join('\n');
}
const BLANK_TEMPLATE = '【料理名】\n【よみ】\n【家での呼び方】\n【だれの料理】母\n【出典】\n【季節・行事】\n【材料】\n\n【手順】\n\n【母の言葉・思い出】\n\n【確かさ】\n';

/* 取り込んだ内容を、保存できる記録の形にする */
function toRecord(p) {
  const now = Date.now();
  const created = p.created ? new Date(p.created + 'T12:00:00').getTime() : now;
  return {
    id: newId('r'), name: p.name, yomi: p.yomi, yobina: p.yobina, dare: p.dare, shutten: p.shutten,
    tags: p.tags, ingredients: p.ingredients, steps: p.steps, omoide: p.omoide,
    tashikasa: p.tashikasa, status: p.status, photos: [], cooked: p.cooked || [],
    createdAt: created, updatedAt: now
  };
}

/* ---------- 季節と行事 ---------- */
const MONTH_EVENTS = {
  1: ['正月', 'お正月', '七草', '鏡開き', '小正月'], 2: ['節分', 'バレンタイン'], 3: ['ひな祭り', 'ひなまつり', '桃の節句', '彼岸', 'お彼岸'],
  4: ['花見', 'お花見', '入学'], 5: ['こどもの日', '端午', '端午の節句', '母の日'], 6: ['父の日', '梅雨'],
  7: ['七夕', '土用', '土用の丑'], 8: ['お盆', '盆'], 9: ['彼岸', 'お彼岸', '十五夜', '月見', 'お月見', '敬老の日'],
  10: ['運動会', 'ハロウィン'], 11: ['七五三', '新米'], 12: ['冬至', 'クリスマス', '年越し', '大晦日', 'おせち', '正月', 'お正月']
};
function currentSeason(m) { return m >= 3 && m <= 5 ? '春' : m >= 6 && m <= 8 ? '夏' : m >= 9 && m <= 11 ? '秋' : '冬'; }
function nowWords() {
  const m = new Date().getMonth() + 1;
  return { season: currentSeason(m), events: MONTH_EVENTS[m] || [] };
}
function isNowRecipe(r, w) {
  const t = r.tags || [];
  return t.includes(w.season) || t.some(x => w.events.includes(x));
}

/* ---------- 画面の切り替え（ルーター） ---------- */
let edit = null;            // 編集中の内容
let leaving = false;
let lastHash = location.hash || '#/';
window.addEventListener('hashchange', () => {
  if (leaving) { leaving = false; return; }
  const isEditHash = h => /^#\/(edit|new)/.test(h || '');
  if (edit && edit.dirty && isEditHash(lastHash) && !isEditHash(location.hash)) {
    if (!confirm('保存していない変更があります。保存せずに戻りますか？')) {
      leaving = true; location.hash = lastHash; return;
    }
  }
  route();
});
function go(h) { location.hash = h; }

async function route() {
  const h = location.hash || '#/';
  lastHash = h;
  const parts = h.replace(/^#\/?/, '').split('/');
  if (parts[0] !== 'cook') releaseWake();
  if (parts[0] !== 'edit' && parts[0] !== 'new') edit = null;
  window.scrollTo(0, 0);
  try {
    switch (parts[0]) {
      case 'r': await renderDetail(decodeURIComponent(parts[1] || '')); break;
      case 'edit': await renderEdit(decodeURIComponent(parts[1] || '')); break;
      case 'new': await renderEdit(''); break;
      case 'cook': await renderCook(decodeURIComponent(parts[1] || '')); break;
      case 'import': renderImport(); break;
      case 'backup': await renderBackup(); break;
      default: await renderHome();
    }
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<div class="pad"><p class="warn">うまく表示できませんでした：${esc(e.message || e)}</p><p><a class="btn" href="#/">一覧へ戻る</a></p></div>`;
  }
}

/* ---------- 一覧 ---------- */
const F = { q: '', dare: '', season: '', gyoji: '', status: '', tashi: '' };
let allRecipes = [];
function lastCooked(r) { return (r.cooked || []).reduce((a, c) => c.date > a ? c.date : a, ''); }
function sortRecipes(list, how) {
  const a = list.slice();
  if (how === 'name') a.sort((x, y) => (x.yomi || x.name).localeCompare(y.yomi || y.name, 'ja'));
  else if (how === 'created') a.sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));
  else a.sort((x, y) => { const c = lastCooked(y).localeCompare(lastCooked(x)); return c || (y.updatedAt || 0) - (x.updatedAt || 0); });
  return a;
}
function searchText(r) {
  return norm([r.name, r.yomi, r.yobina, r.dare, r.shutten, (r.tags || []).join(' '), r.omoide,
    (r.ingredients || []).map(i => [i.name, i.amount, i.meyasu, i.keisoku].join(' ')).join(' '),
    (r.steps || []).map(s => s.text + ' ' + (s.tips || []).join(' ')).join(' '),
    (r.cooked || []).map(c => c.memo).join(' ')].join(' '));
}
function filtered() {
  const qs = norm(F.q).split(/\s+/).filter(Boolean);
  return allRecipes.filter(r => {
    if (F.dare && (r.dare || '') !== F.dare) return false;
    if (F.season && !(r.tags || []).includes(F.season)) return false;
    if (F.gyoji && !(r.tags || []).includes(F.gyoji)) return false;
    if (F.status && r.status !== F.status) return false;
    if (F.tashi && r.tashikasa !== F.tashi) return false;
    if (qs.length) { const t = searchText(r); if (!qs.every(q => t.includes(q))) return false; }
    return true;
  });
}
function cardHTML(r) {
  const pid = (r.photos || [])[0];
  const chips = [];
  if (r.status === 'draft') chips.push('<span class="chip draft">下書き</span>');
  if (r.tashikasa === TASHIKASA[2]) chips.push('<span class="chip unsure">分からない所あり</span>');
  if (r.dare) chips.push(`<span class="chip">${esc(r.dare)}</span>`);
  (r.tags || []).slice(0, 4).forEach(t => chips.push(`<span class="chip tag">${esc(t)}</span>`));
  return `<a class="card" href="#/r/${encodeURIComponent(r.id)}">
    <div class="thumb">${pid ? `<img data-pid="${esc(pid)}" alt="">` : '<span class="noimg">🍲</span>'}</div>
    <div class="cbody"><div class="cname">${esc(r.name)}</div>
    ${r.yobina ? `<div class="csub">${esc(r.yobina)}</div>` : ''}
    <div class="chips">${chips.join('')}</div></div></a>`;
}
function backupBanner() {
  if (!allRecipes.length) return '';
  const last = localStorage.getItem(LS.lastExport);
  const days = last ? Math.floor((Date.now() - new Date(last).getTime()) / 86400000) : null;
  if (days !== null && days < REMIND_DAYS) return '';
  const msg = days === null ? 'まだ控えを書き出していません。' : `最後に控えを書き出してから ${days} 日たちました。`;
  return `<a class="banner" href="#/backup">⚠ ${msg} スマホが壊れたときのために、控えを作りましょう。</a>`;
}
function selectHTML(id, label, opts, val) {
  return `<label class="sel"><span>${label}</span><select id="${id}"><option value="">すべて</option>${opts.map(o => `<option value="${esc(o[0])}"${o[0] === val ? ' selected' : ''}>${esc(o[1])}</option>`).join('')}</select></label>`;
}
async function renderHome() {
  allRecipes = await idbAll('recipes');
  const sort = localStorage.getItem(LS.sort) || 'recent';
  const dares = [...new Set(allRecipes.map(r => r.dare).filter(Boolean))].sort();
  const gyojis = [...new Set(allRecipes.flatMap(r => r.tags || []).filter(t => !SEASONS.includes(t)))].sort((a, b) => a.localeCompare(b, 'ja'));
  $('#app').innerHTML = `
    ${backupBanner()}
    <div class="searchbar"><input id="q" type="search" placeholder="料理名・材料・母の言葉で探す" value="${esc(F.q)}"></div>
    <details class="filters"${(F.dare || F.season || F.gyoji || F.status || F.tashi) ? ' open' : ''}>
      <summary>絞り込み・並び順</summary>
      <div class="fgrid">
        ${selectHTML('f-dare', 'だれの料理', dares.map(d => [d, d]), F.dare)}
        ${selectHTML('f-season', '季節', SEASONS.map(s => [s, s]), F.season)}
        ${selectHTML('f-gyoji', '行事など', gyojis.map(g => [g, g]), F.gyoji)}
        ${selectHTML('f-status', '状態', [['draft', '下書き'], ['done', '清書済み']], F.status)}
        ${selectHTML('f-tashi', '確かさ', TASHIKASA.map(t => [t, t]), F.tashi)}
        <label class="sel"><span>並び順</span><select id="f-sort">
          <option value="recent"${sort === 'recent' ? ' selected' : ''}>最近作った順</option>
          <option value="created"${sort === 'created' ? ' selected' : ''}>登録した順</option>
          <option value="name"${sort === 'name' ? ' selected' : ''}>名前順</option></select></label>
      </div>
      <button class="btn small" id="f-clear">絞り込みをやめる</button>
    </details>
    <div id="list"></div>
    <div class="fab-row">
      <a class="btn primary big" href="#/new">＋ 新しく書く</a>
      <a class="btn big" href="#/import">貼り付けて取り込む</a>
    </div>
    <p class="foot muted">うちあじ 版 ${APP_VERSION}</p>`;
  const upd = () => renderList();
  $('#q').addEventListener('input', e => { F.q = e.target.value; upd(); });
  [['f-dare', 'dare'], ['f-season', 'season'], ['f-gyoji', 'gyoji'], ['f-status', 'status'], ['f-tashi', 'tashi']].forEach(([id, k]) => {
    $('#' + id).addEventListener('change', e => { F[k] = e.target.value; upd(); });
  });
  $('#f-sort').addEventListener('change', e => { localStorage.setItem(LS.sort, e.target.value); upd(); });
  $('#f-clear').addEventListener('click', () => { Object.assign(F, { dare: '', season: '', gyoji: '', status: '', tashi: '' }); renderHome(); });
  renderList();
}
function renderList() {
  const box = $('#list');
  if (!box) return;
  const sort = localStorage.getItem(LS.sort) || 'recent';
  if (!allRecipes.length) {
    box.innerHTML = `<div class="empty"><p>まだ料理がありません。</p><p>「新しく書く」で1品ずつ書くか、「貼り付けて取り込む」で、整えた文章をまとめて入れられます。</p></div>`;
    return;
  }
  const list = sortRecipes(filtered(), sort);
  const plain = !F.q && !F.dare && !F.season && !F.gyoji && !F.status && !F.tashi;
  let html = '';
  if (plain) {
    const w = nowWords();
    const now = list.filter(r => isNowRecipe(r, w));
    if (now.length) {
      html += `<h2 class="sec">いまの季節・行事の料理 <span class="muted">（${esc(w.season)}・${esc(w.events.slice(0, 3).join('・'))}など）</span></h2>`;
      html += `<div class="cards">${now.map(cardHTML).join('')}</div>`;
      html += `<h2 class="sec">すべての料理 <span class="muted">${list.length}品</span></h2>`;
    } else {
      html += `<h2 class="sec">すべての料理 <span class="muted">${list.length}品</span></h2>`;
    }
  } else {
    html += `<h2 class="sec">見つかった料理 <span class="muted">${list.length}品</span></h2>`;
  }
  html += list.length ? `<div class="cards">${list.map(cardHTML).join('')}</div>` : '<p class="muted pad">見つかりませんでした。</p>';
  box.innerHTML = html;
  hydratePhotos(box);
}

/* ---------- 1品の表示 ---------- */
async function renderDetail(id) {
  const r = await idbGet('recipes', id);
  if (!r) { $('#app').innerHTML = '<p class="pad">この料理は見つかりませんでした。</p><p class="pad"><a class="btn" href="#/">一覧へ</a></p>'; return; }
  const ing = (r.ingredients || []).map(i => `<li><span class="iname">${esc(i.name)}</span><span class="iamt">${esc(i.amount)}</span>
      ${(i.meyasu || i.keisoku) ? `<div class="imeta">${i.meyasu ? '目安 ' + esc(i.meyasu) : ''}${i.meyasu && i.keisoku ? '　' : ''}${i.keisoku ? '計測 ' + esc(i.keisoku) : ''}</div>` : ''}</li>`).join('');
  const steps = (r.steps || []).map(s => `<li>${s.text ? `<div>${esc(s.text)}</div>` : ''}
      ${(s.tips || []).map(t => `<div class="tip">※ ${esc(t)}</div>`).join('')}
      ${s.photo ? `<img class="stepimg" data-pid="${esc(s.photo)}" data-kind="big" data-open="${esc(s.photo)}" alt="">` : ''}</li>`).join('');
  const cooked = (r.cooked || []).slice().sort((a, b) => b.date.localeCompare(a.date));
  $('#app').innerHTML = `
    <article class="detail">
      <h1>${esc(r.name)}</h1>
      ${r.yobina ? `<p class="sub">「${esc(r.yobina)}」</p>` : ''}
      <div class="chips">
        ${r.status === 'draft' ? '<span class="chip draft">下書き</span>' : '<span class="chip">清書済み</span>'}
        ${r.dare ? `<span class="chip">${esc(r.dare)}</span>` : ''}
        ${(r.tags || []).map(t => `<span class="chip tag">${esc(t)}</span>`).join('')}
      </div>
      <a class="btn primary big wide" href="#/cook/${encodeURIComponent(r.id)}">🍳 これを作る（作るとき画面）</a>
      ${(r.photos || []).length ? `<div class="photos">${r.photos.map(p => `<img data-pid="${esc(p)}" data-open="${esc(p)}" alt="">`).join('')}</div>` : ''}
      ${ing ? `<h2>材料</h2><ul class="ings">${ing}</ul>` : ''}
      ${steps ? `<h2>手順</h2><ol class="steps">${steps}</ol>` : ''}
      ${r.omoide ? `<h2>母の言葉・思い出</h2><div class="omoide">${nl2br(r.omoide)}</div>` : ''}
      <h2>作った記録</h2>
      ${cooked.length ? `<ul class="cooked">${cooked.map(c => `<li><b>${esc(c.date)}</b> ${esc(c.memo)} <button class="x" data-del-cook="${esc(c.date)}|${esc(c.memo)}" aria-label="消す">✕</button></li>`).join('')}</ul>` : '<p class="muted">まだありません。</p>'}
      <button class="btn small" id="add-cook">＋ 作った記録を足す</button>
      <dl class="meta">
        ${r.tashikasa ? `<dt>確かさ</dt><dd>${esc(r.tashikasa)}</dd>` : ''}
        ${r.shutten ? `<dt>出典</dt><dd>${esc(r.shutten)}</dd>` : ''}
        ${r.yomi ? `<dt>よみ</dt><dd>${esc(r.yomi)}</dd>` : ''}
        <dt>記録した日</dt><dd>${esc(ymd(r.createdAt))}</dd>
      </dl>
      <div class="row">
        <a class="btn" href="#/edit/${encodeURIComponent(r.id)}">書き直す</a>
        <button class="btn" id="copy-text">文章でコピー</button>
        <button class="btn danger" id="del">この料理を消す</button>
      </div>
    </article>`;
  hydratePhotos($('#app'));
  $$('[data-open]').forEach(el => el.addEventListener('click', () => showPhoto(el.dataset.open)));
  $('#add-cook').addEventListener('click', () => cookMemoDialog(r, false));
  $$('[data-del-cook]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('この作った記録を消しますか？')) return;
    const [d, ...m] = b.dataset.delCook.split('|'); const memo = m.join('|');
    const i = r.cooked.findIndex(c => c.date === d && (c.memo || '') === memo);
    if (i >= 0) { r.cooked.splice(i, 1); r.updatedAt = Date.now(); await idbPut('recipes', r); renderDetail(r.id); }
  }));
  $('#copy-text').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(formatRecipe(r, true)); toast('文章をコピーしました'); }
    catch (e) { toast('コピーできませんでした'); }
  });
  $('#del').addEventListener('click', async () => {
    if (!confirm(`「${r.name}」を消します。元に戻せません。消してよいですか？`)) return;
    await idbDel('recipes', r.id); await cleanPhotos(); toast('消しました'); go('#/');
  });
}

/* 作った記録のメモ（作るとき画面の最後・表示画面から） */
function cookMemoDialog(r, fromCook) {
  const dlg = $('#dlg');
  dlg.className = 'form-dlg';
  dlg.onclick = null;
  dlg.innerHTML = `<form method="dialog" class="memo">
      <h2>${fromCook ? 'おつかれさまでした' : '作った記録を足す'}</h2>
      <label>作った日<input type="date" name="date" value="${ymd()}" required></label>
      <label>ひとことメモ<textarea name="memo" rows="4" placeholder="例：少し甘かった。母の味に近づいた。"></textarea></label>
      <div class="row"><button class="btn primary" value="ok">残す</button><button class="btn" value="cancel">${fromCook ? '残さずに終わる' : 'やめる'}</button></div>
    </form>`;
  dlg.showModal();
  dlg.onclose = async () => {
    dlg.onclose = null;
    if (dlg.returnValue === 'ok') {
      const f = $('form', dlg);
      r.cooked = r.cooked || [];
      r.cooked.push({ date: f.date.value || ymd(), memo: f.memo.value.trim() });
      r.updatedAt = Date.now();
      await idbPut('recipes', r);
      toast('作った記録を残しました');
    }
    if (fromCook) go('#/r/' + encodeURIComponent(r.id)); else renderDetail(r.id);
  };
}

/* ---------- 書く・書き直す ---------- */
async function renderEdit(id) {
  let r;
  if (id) {
    r = await idbGet('recipes', id);
    if (!r) { go('#/'); return; }
  } else {
    r = { id: newId('r'), name: '', yomi: '', yobina: '', dare: '母', shutten: '', tags: [], ingredients: [], steps: [], omoide: '', tashikasa: '', status: 'draft', photos: [], cooked: [], createdAt: Date.now(), updatedAt: Date.now() };
  }
  if (!edit || edit.id !== r.id) {
    edit = { id: r.id, isNew: !id, base: r, photos: (r.photos || []).slice(), stepPhotos: (r.steps || []).map(s => s.photo || ''), dirty: false };
  }
  $('#app').innerHTML = `
    <form class="edit" id="ef" autocomplete="off">
      <h1>${edit.isNew ? '新しく書く' : '書き直す'}</h1>
      <label>料理名 <b class="req">必須</b><input name="name" value="${esc(r.name)}" required></label>
      <label>よみ（名前順に並べるときに使います。なくても可）<input name="yomi" value="${esc(r.yomi)}"></label>
      <label>家での呼び方<input name="yobina" value="${esc(r.yobina)}" placeholder="例：お母さんの煮しめ"></label>
      <label>だれの料理<input name="dare" value="${esc(r.dare)}" list="dare-list"></label>
      <datalist id="dare-list"><option value="母"><option value="自分"></datalist>
      <label>出典（本の名前・URL。なくても可）<input name="shutten" value="${esc(r.shutten)}"></label>
      <label>季節・行事（「、」で区切る）<input name="tags" value="${esc((r.tags || []).join('、'))}" placeholder="例：冬、正月"></label>
      <div class="quick">${SEASONS.map(s => `<button type="button" class="chipbtn" data-tag="${s}">${s}</button>`).join('')}</div>

      <label>材料（1行に1つ。「名前　分量」）<textarea name="ing" rows="8" placeholder="鶏もも肉　1枚&#10;砂糖　ひとつまみ（目安 小さじ1）（計測 4g）">${esc((r.ingredients || []).map(ingToLine).join('\n'))}</textarea></label>
      <p class="hint">分量のあとに（目安 …）（計測 …）を付けられます。分かったときに足せば大丈夫です。</p>

      <label>手順（1行に1つ。「※」で始まる行は、その上の手順のコツ）<textarea name="steps" rows="10" placeholder="鶏肉をひと口大に切る&#10;れんこんは酢水にさらす&#10;※母「さらしすぎると歯ごたえがなくなる」">${esc(stepsToLines(r.steps))}</textarea></label>
      <details class="steppho"><summary>手順ごとの写真</summary><div id="step-photos"></div></details>

      <label>母の言葉・思い出<textarea name="omoide" rows="5">${esc(r.omoide)}</textarea></label>

      <label>確かさ<select name="tashikasa"><option value="">（選ばない）</option>${TASHIKASA.map(t => `<option${t === r.tashikasa ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>状態<select name="status"><option value="draft"${r.status === 'draft' ? ' selected' : ''}>下書き</option><option value="done"${r.status === 'done' ? ' selected' : ''}>清書済み</option></select></label>

      <h2>写真（できあがり・途中の様子）</h2>
      <div class="photos edit-photos" id="ph-list"></div>
      <label class="btn filebtn">写真を足す<input type="file" accept="image/*" multiple id="ph-add" hidden></label>

      <div class="row sticky-save">
        <button class="btn primary big" type="submit">保存する</button>
        <button class="btn big" type="button" id="cancel">やめる</button>
      </div>
    </form>`;
  const f = $('#ef');
  f.addEventListener('input', () => { edit.dirty = true; });
  $$('.chipbtn', f).forEach(b => b.addEventListener('click', () => {
    const tags = splitTags(f.tags.value);
    if (!tags.includes(b.dataset.tag)) tags.push(b.dataset.tag);
    f.tags.value = tags.join('、'); edit.dirty = true;
  }));
  const drawPhotos = () => {
    $('#ph-list').innerHTML = edit.photos.map((p, i) => `<div class="ph"><img data-pid="${esc(p)}" alt=""><button type="button" class="x" data-rm="${i}" aria-label="外す">✕</button></div>`).join('') || '<p class="muted">まだありません。</p>';
    hydratePhotos($('#ph-list'));
    $$('[data-rm]', $('#ph-list')).forEach(b => b.addEventListener('click', () => { edit.photos.splice(+b.dataset.rm, 1); edit.dirty = true; drawPhotos(); }));
  };
  drawPhotos();
  $('#ph-add').addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    for (const file of files) {
      try { toast('写真を縮めて保存しています…'); edit.photos.push(await makePhoto(file)); edit.dirty = true; }
      catch (err) { toast('写真を読めませんでした'); }
    }
    e.target.value = ''; drawPhotos();
  });
  const drawStepPhotos = () => {
    const steps = parseSteps(f.steps.value.split('\n'));
    const box = $('#step-photos');
    if (!steps.length) { box.innerHTML = '<p class="muted">先に手順を書いてください。</p>'; return; }
    box.innerHTML = '<p class="hint">写真は手順の順番で結び付きます。手順の行を入れ替えたら、ここも確かめてください。</p>' +
      steps.map((s, i) => `<div class="sp"><div class="sptext"><b>${i + 1}.</b> ${esc(s.text || '（コツのみ）')}</div>
        ${edit.stepPhotos[i] ? `<img data-pid="${esc(edit.stepPhotos[i])}" alt=""><button type="button" class="btn small" data-sprm="${i}">外す</button>` : ''}
        <label class="btn small filebtn">${edit.stepPhotos[i] ? '替える' : '写真を付ける'}<input type="file" accept="image/*" data-spadd="${i}" hidden></label></div>`).join('');
    hydratePhotos(box);
    $$('[data-sprm]', box).forEach(b => b.addEventListener('click', () => { edit.stepPhotos[+b.dataset.sprm] = ''; edit.dirty = true; drawStepPhotos(); }));
    $$('[data-spadd]', box).forEach(inp => inp.addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0]; if (!file) return;
      try { toast('写真を縮めて保存しています…'); edit.stepPhotos[+inp.dataset.spadd] = await makePhoto(file); edit.dirty = true; }
      catch (err) { toast('写真を読めませんでした'); }
      drawStepPhotos();
    }));
  };
  $('.steppho').addEventListener('toggle', e => { if (e.target.open) drawStepPhotos(); });
  f.steps.addEventListener('change', () => { if ($('.steppho').open) drawStepPhotos(); });
  $('#cancel').addEventListener('click', () => {
    if (edit.dirty && !confirm('保存していない変更があります。保存せずに戻りますか？')) return;
    const back = edit.isNew ? '#/' : '#/r/' + encodeURIComponent(edit.id);
    edit = null; go(back);
  });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const name = f.name.value.trim();
    if (!name) { toast('料理名を入れてください'); f.name.focus(); return; }
    const steps = parseSteps(f.steps.value.split('\n')).map((s, i) => edit.stepPhotos[i] ? Object.assign(s, { photo: edit.stepPhotos[i] }) : s);
    const rec = Object.assign({}, edit.base, {
      name, yomi: f.yomi.value.trim(), yobina: f.yobina.value.trim(), dare: f.dare.value.trim(), shutten: f.shutten.value.trim(),
      tags: splitTags(f.tags.value),
      ingredients: f.ing.value.split('\n').map(parseIngLine).filter(Boolean),
      steps, omoide: f.omoide.value.trim(), tashikasa: f.tashikasa.value, status: f.status.value,
      photos: edit.photos.slice(), updatedAt: Date.now()
    });
    await idbPut('recipes', rec);
    await cleanPhotos();
    edit = null;
    toast('保存しました');
    go('#/r/' + encodeURIComponent(rec.id));
  });
}

/* ---------- 取り込み ---------- */
let pending = [];
function renderImport() {
  $('#app').innerHTML = `
    <div class="pad">
      <h1>貼り付けて取り込む</h1>
      <p>決まった書き方（テンプレート）の文章を貼り付けます。【料理名】の行が来るたびに、次の1品として読み取ります。</p>
      <textarea id="imp" rows="14" placeholder="【料理名】筑前煮&#10;【材料】&#10;鶏もも肉　1枚&#10;…"></textarea>
      <div class="row">
        <button class="btn primary" id="read">読み取る</button>
        <button class="btn" id="paste">貼り付け</button>
        <button class="btn" id="tpl">空のテンプレートをコピー</button>
      </div>
      <div id="preview"></div>
    </div>`;
  $('#paste').addEventListener('click', async () => {
    try { $('#imp').value = await navigator.clipboard.readText(); toast('貼り付けました'); }
    catch (e) { toast('入力欄を長押しして「貼り付け」を選んでください'); }
  });
  $('#tpl').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(BLANK_TEMPLATE); toast('空のテンプレートをコピーしました'); }
    catch (e) { $('#imp').value = BLANK_TEMPLATE; toast('入力欄に入れました'); }
  });
  $('#read').addEventListener('click', async () => {
    pending = parseTemplate($('#imp').value);
    const names = new Set((await idbAll('recipes')).map(r => r.name));
    const pv = $('#preview');
    if (!pending.length) { pv.innerHTML = '<p class="warn">料理が見つかりませんでした。【料理名】の行があるか確かめてください。</p>'; return; }
    pv.innerHTML = `<h2>${pending.length}品を読み取りました</h2>
      <ul class="pv">${pending.map(p => `<li><b>${esc(p.name)}</b>　材料${p.ingredients.length}・手順${p.steps.length}
        ${p.status === 'draft' ? '<span class="chip draft">下書き</span>' : ''}
        ${names.has(p.name) ? '<span class="chip unsure">同じ名前の料理がもうあります</span>' : ''}</li>`).join('')}</ul>
      <p class="hint">同じ名前があっても、別の1品として足します。</p>
      <button class="btn primary big" id="do-imp">この内容で取り込む</button>`;
    $('#do-imp').addEventListener('click', async () => {
      const recs = pending.map(toRecord);
      await idbPutMany('recipes', recs);
      pending = [];
      toast(recs.length + '品を取り込みました');
      go(recs.length === 1 ? '#/r/' + encodeURIComponent(recs[0].id) : '#/');
    });
  });
}

/* ---------- 作るとき画面 ---------- */
let cook = null;
let wakeLock = null;
async function requestWake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; updWake(); });
    }
  } catch (e) { wakeLock = null; }
  updWake();
}
function releaseWake() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } cook = null; }
function updWake() { const el = $('#wake'); if (el) el.textContent = wakeLock ? '画面は消えません' : '画面が消えることがあります'; }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && cook && !wakeLock) requestWake();
});

function findTimes(text) {
  const t = String(text || '').normalize('NFKC');
  const re = /(\d+(?:\.\d+)?)(?:\s*[〜~\-]\s*(\d+(?:\.\d+)?))?\s*(時間|分|秒)(半)?(?!の)/g;
  const out = []; let m;
  while ((m = re.exec(t))) {
    const n = parseFloat(m[1]);
    let sec = m[3] === '時間' ? n * 3600 : m[3] === '分' ? n * 60 : n;
    if (m[4]) sec += m[3] === '時間' ? 1800 : m[3] === '分' ? 30 : 0;
    if (sec > 0 && sec <= 6 * 3600) out.push({ sec: Math.round(sec), label: fmtDur(Math.round(sec)) });
  }
  return out;
}
function fmtDur(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return (h ? h + '時間' : '') + (m ? m + '分' : '') + (s ? s + '秒' : '') || '0秒';
}

async function renderCook(id) {
  const r = await idbGet('recipes', id);
  if (!r) { go('#/'); return; }
  if (!cook || cook.id !== id) cook = { id, r, step: 0, tab: (r.steps || []).length ? 'steps' : 'ing', checks: new Set() };
  else cook.r = r;
  requestWake();
  drawCook();
}
function stepCard(s, i, n) {
  const times = findTimes(s.text + ' ' + (s.tips || []).join(' '));
  return `<div class="cstep">
    <div class="cnum">手順 ${i + 1} / ${n}</div>
    ${s.text ? `<div class="ctext">${esc(s.text)}</div>` : ''}
    ${(s.tips || []).map(t => `<div class="ctip">※ ${esc(t)}</div>`).join('')}
    ${s.photo ? `<img class="cimg" data-pid="${esc(s.photo)}" data-kind="big" alt="">` : ''}
    ${times.length ? `<div class="ctimers">${times.map(t => `<button class="btn timerbtn" data-sec="${t.sec}" data-label="手順${i + 1}　${esc(t.label)}">⏱ ${esc(t.label)}</button>`).join('')}</div>` : ''}
  </div>`;
}
function drawCook() {
  const r = cook.r, steps = r.steps || [], ings = r.ingredients || [];
  const mode = localStorage.getItem(LS.stepMode) || 'one';
  const n = steps.length;
  if (cook.step >= n) cook.step = Math.max(0, n - 1);
  let body = '';
  if (cook.tab === 'ing') {
    body = ings.length ? `<ul class="cings">${ings.map((i, k) => `<li class="${cook.checks.has(k) ? 'done' : ''}" data-ck="${k}">
        <span class="box">${cook.checks.has(k) ? '✓' : ''}</span>
        <span class="iname">${esc(i.name)}</span><span class="iamt">${esc(i.amount)}</span>
        ${(i.meyasu || i.keisoku) ? `<div class="imeta">${i.meyasu ? '目安 ' + esc(i.meyasu) : ''}${i.meyasu && i.keisoku ? '　' : ''}${i.keisoku ? '計測 ' + esc(i.keisoku) : ''}</div>` : ''}</li>`).join('')}</ul>`
      : '<p class="muted pad">材料は書かれていません。</p>';
    body += `<button class="btn big wide" data-tab="steps">手順へ →</button>`;
  } else if (!n) {
    body = '<p class="muted pad">手順は書かれていません。</p>';
  } else if (mode === 'one') {
    body = stepCard(steps[cook.step], cook.step, n) + `
      <div class="cnav">
        <button class="btn huge" id="prev" ${cook.step === 0 ? 'disabled' : ''}>← 戻る</button>
        ${cook.step < n - 1 ? '<button class="btn primary huge" id="next">次へ →</button>' : '<button class="btn primary huge" id="finish">できあがり</button>'}
      </div>`;
  } else {
    body = steps.map((s, i) => stepCard(s, i, n)).join('') + '<button class="btn primary huge wide" id="finish">できあがり</button>';
  }
  $('#app').innerHTML = `
    <div class="cook">
      <div class="chead">
        <div class="ctitle">${esc(r.name)}</div>
        <a class="btn small" href="#/r/${encodeURIComponent(r.id)}">閉じる</a>
      </div>
      <div class="ctabs">
        <button class="tab ${cook.tab === 'ing' ? 'on' : ''}" data-tab="ing">材料</button>
        <button class="tab ${cook.tab === 'steps' ? 'on' : ''}" data-tab="steps">手順</button>
        ${cook.tab === 'steps' && n ? `<button class="tab mode" id="mode">${mode === 'one' ? 'ぜんぶ表示' : '1つずつ表示'}</button>` : ''}
      </div>
      <div class="cbodywrap">${body}</div>
      <div class="cfoot"><span id="wake" class="muted"></span><button class="btn small" id="add-timer">＋ タイマー</button></div>
    </div>`;
  updWake();
  hydratePhotos($('#app'));
  $$('[data-tab]').forEach(b => b.addEventListener('click', () => { cook.tab = b.dataset.tab; drawCook(); window.scrollTo(0, 0); }));
  $$('[data-ck]').forEach(li => li.addEventListener('click', () => {
    const k = +li.dataset.ck; cook.checks.has(k) ? cook.checks.delete(k) : cook.checks.add(k); drawCook();
  }));
  const mb = $('#mode');
  if (mb) mb.addEventListener('click', () => { localStorage.setItem(LS.stepMode, mode === 'one' ? 'all' : 'one'); drawCook(); });
  const pv = $('#prev'), nx = $('#next'), fi = $('#finish');
  if (pv) pv.addEventListener('click', () => { cook.step--; drawCook(); window.scrollTo(0, 0); });
  if (nx) nx.addEventListener('click', () => { cook.step++; drawCook(); window.scrollTo(0, 0); });
  if (fi) fi.addEventListener('click', () => cookMemoDialog(cook.r, true));
  $$('.timerbtn').forEach(b => b.addEventListener('click', () => startTimer(+b.dataset.sec, b.dataset.label)));
  $('#add-timer').addEventListener('click', () => {
    const v = prompt('何分のタイマーにしますか？（数字）', '5');
    if (v == null) return;
    const min = parseFloat(String(v).normalize('NFKC'));
    if (!(min > 0)) { toast('数字で入れてください'); return; }
    startTimer(Math.round(min * 60), fmtDur(Math.round(min * 60)));
  });
}

/* ---------- タイマー ---------- */
const timers = [];
let tickId = null, alarmId = null, actx = null;
function ensureAudio() {
  if (!actx) { const C = window.AudioContext || window.webkitAudioContext; if (C) actx = new C(); }
  if (actx && actx.state === 'suspended') actx.resume();
}
function beep() {
  if (!actx) return;
  const t0 = actx.currentTime;
  for (let i = 0; i < 3; i++) {
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = 880; o.connect(g); g.connect(actx.destination);
    const s = t0 + i * 0.3;
    g.gain.setValueAtTime(0.0001, s);
    g.gain.exponentialRampToValueAtTime(0.6, s + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, s + 0.22);
    o.start(s); o.stop(s + 0.25);
  }
}
function startTimer(sec, label) {
  ensureAudio();
  timers.push({ id: newId('t'), label, end: Date.now() + sec * 1000, ringing: false });
  toast('タイマー開始：' + label);
  if (!tickId) tickId = setInterval(tickTimers, 500);
  tickTimers();
}
function stopTimer(id) {
  const i = timers.findIndex(t => t.id === id);
  if (i >= 0) timers.splice(i, 1);
  tickTimers();
}
function tickTimers() {
  const box = $('#timers');
  const now = Date.now();
  timers.forEach(t => { if (!t.ringing && now >= t.end) t.ringing = true; });
  if (!timers.length) { box.hidden = true; box.innerHTML = ''; clearInterval(tickId); tickId = null; }
  else {
    box.hidden = false;
    box.innerHTML = timers.map(t => {
      const left = Math.max(0, Math.ceil((t.end - now) / 1000));
      const mm = Math.floor(left / 60), ss = left % 60;
      return `<div class="timer ${t.ringing ? 'ringing' : ''}"><span class="tl">${esc(t.label)}</span>
        <span class="tt">${t.ringing ? '時間です！' : mm + ':' + pad2(ss)}</span>
        <button class="btn small" data-stop="${t.id}">${t.ringing ? '止める' : 'やめる'}</button></div>`;
    }).join('');
    $$('[data-stop]', box).forEach(b => b.addEventListener('click', () => stopTimer(b.dataset.stop)));
  }
  const ringing = timers.some(t => t.ringing);
  if (ringing && !alarmId) { ring(); alarmId = setInterval(ring, 1600); }
  if (!ringing && alarmId) { clearInterval(alarmId); alarmId = null; }
}
function ring() { beep(); if (navigator.vibrate) navigator.vibrate([300, 150, 300]); }

/* ---------- 控え（書き出し・読み込み） ---------- */
function blobToDataURL(b) {
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(b); });
}
async function dataURLToBlob(u) { return (await fetch(u)).blob(); }
let prepared = null;   // 作り終えた控え

async function renderBackup() {
  const recipes = await idbAll('recipes');
  const last = localStorage.getItem(LS.lastExport);
  let persisted = null, est = null;
  try { if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted(); } catch (e) {}
  try { if (navigator.storage && navigator.storage.estimate) est = await navigator.storage.estimate(); } catch (e) {}
  $('#app').innerHTML = `
    <div class="pad backup">
      <h1>控え（書き出しと読み込み）</h1>
      <p>記録はこのスマホの中だけにあります。スマホを替えたときや壊れたときのために、ときどき控えを作って OneDrive などに残してください。</p>
      <dl class="meta">
        <dt>料理の数</dt><dd>${recipes.length}品</dd>
        <dt>最後に控えを書き出した日</dt><dd>${last ? esc(ymd(last)) : 'まだありません'}</dd>
        <dt>記録の保護</dt><dd>${persisted === true ? '保護されています（スマホが勝手に消しません）' : persisted === false ? 'まだ保護されていません。ホーム画面に追加して使うと保護されやすくなります。' : '確かめられませんでした'}</dd>
        ${est ? `<dt>使っている容量</dt><dd>約 ${(est.usage / 1048576).toFixed(1)} MB</dd>` : ''}
      </dl>

      <h2>1. 完全な控え（写真も含む）</h2>
      <p class="hint">元に戻すときに使うファイルです（uchiaji-backup-日付.json）。</p>
      <button class="btn primary big wide" id="mk-full">完全な控えを作る</button>
      <div id="out-full"></div>

      <h2>2. 読める控え（文章）</h2>
      <p class="hint">テンプレートと同じ書き方の文章です。パソコンのメモ帳でも読めます。写真は入りません。この文章を「取り込み」に貼れば、写真以外は戻せます。</p>
      <button class="btn big wide" id="mk-text">読める控えを作る</button>
      <div id="out-text"></div>

      <h2>3. 控えから戻す</h2>
      <p class="hint">完全な控え（.json）を選びます。</p>
      <label class="radio"><input type="radio" name="mode" value="add" checked> 足す（同じ料理は新しいほうを残す）</label>
      <label class="radio"><input type="radio" name="mode" value="replace"> 全部置き換える（いまの記録は消えます）</label>
      <label class="btn big wide filebtn">控えのファイルを選ぶ<input type="file" id="restore" accept=".json,application/json" hidden></label>

      <p class="foot muted">うちあじ 版 ${APP_VERSION}</p>
    </div>`;
  $('#mk-full').addEventListener('click', async e => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = '作っています…';
    try {
      const photos = await idbAll('photos');
      const ph = [];
      for (const p of photos) ph.push({ id: p.id, createdAt: p.createdAt, blob: await blobToDataURL(p.blob), thumb: p.thumb ? await blobToDataURL(p.thumb) : '' });
      const data = { app: 'uchiaji', format: 1, appVersion: APP_VERSION, exportedAt: new Date().toISOString(), recipes: await idbAll('recipes'), photos: ph };
      const name = 'uchiaji-backup-' + ymd() + '.json';
      prepared = new File([JSON.stringify(data)], name, { type: 'application/json' });
      showSave('#out-full', prepared, true);
    } catch (err) { toast('控えを作れませんでした：' + err.message); }
    btn.disabled = false; btn.textContent = '完全な控えを作る';
  });
  $('#mk-text').addEventListener('click', async () => {
    const list = sortRecipes(await idbAll('recipes'), 'name');
    const head = `うちあじ 読める控え ${ymd()}　${list.length}品\n\n`;
    const body = list.map(r => formatRecipe(r, true)).join('\n\n――――――――――\n\n');
    const file = new File([head + body + '\n'], 'uchiaji-text-' + ymd() + '.txt', { type: 'text/plain' });
    showSave('#out-text', file, false);
  });
  $('#restore').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0]; e.target.value = '';
    if (!file) return;
    const mode = $('input[name=mode]:checked').value;
    let data;
    try { data = JSON.parse(await file.text()); } catch (err) { alert('このファイルは読めませんでした。完全な控え（.json）を選んでください。'); return; }
    if (!data || data.app !== 'uchiaji' || !Array.isArray(data.recipes)) { alert('うちあじの控えではないようです。'); return; }
    const msg = mode === 'replace'
      ? `いまの記録をすべて消して、控えの ${data.recipes.length}品 に置き換えます。よいですか？`
      : `控えの ${data.recipes.length}品 を足します（同じ料理は新しいほうを残します）。よいですか？`;
    if (!confirm(msg)) return;
    try {
      const photos = [];
      for (const p of data.photos || []) photos.push({ id: p.id, createdAt: p.createdAt, blob: await dataURLToBlob(p.blob), thumb: p.thumb ? await dataURLToBlob(p.thumb) : null });
      let n = 0;
      if (mode === 'replace') {
        await idbClear('recipes'); await idbClear('photos');
        await idbPutMany('photos', photos); await idbPutMany('recipes', data.recipes); n = data.recipes.length;
      } else {
        const cur = new Map((await idbAll('recipes')).map(r => [r.id, r]));
        const put = data.recipes.filter(r => { const c = cur.get(r.id); return !c || (r.updatedAt || 0) > (c.updatedAt || 0); });
        await idbPutMany('photos', photos); await idbPutMany('recipes', put); n = put.length;
        await cleanPhotos();
      }
      urlCache.clear();
      alert(`戻しました（${n}品を入れました）。`);
      go('#/');
    } catch (err) { alert('戻す途中で止まりました：' + err.message); }
  });
}
function showSave(sel, file, isFull) {
  const box = $(sel);
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  box.innerHTML = `<p class="ok">できました：${esc(file.name)}（${(file.size / 1048576).toFixed(2)} MB）</p>
    <div class="row">
      ${canShare ? '<button class="btn primary" data-act="share">共有して保存（OneDriveなど）</button>' : ''}
      <button class="btn${canShare ? '' : ' primary'}" data-act="dl">ダウンロードする</button>
    </div>
    ${canShare ? '' : '<p class="hint">ダウンロードしたファイルは「ダウンロード」フォルダに入ります。OneDrive のアプリで、そのファイルをアップロードしてください。</p>'}`;
  const mark = () => { if (isFull) localStorage.setItem(LS.lastExport, new Date().toISOString()); };
  const sb = $('[data-act=share]', box);
  if (sb) sb.addEventListener('click', async () => {
    try { await navigator.share({ files: [file], title: file.name }); mark(); toast('共有しました'); }
    catch (e) { if (e.name !== 'AbortError') toast('共有できませんでした。ダウンロードを使ってください'); }
  });
  $('[data-act=dl]', box).addEventListener('click', () => {
    const u = URL.createObjectURL(file);
    const a = document.createElement('a'); a.href = u; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
    mark(); toast('ダウンロードしました');
  });
}

/* ---------- 起動 ---------- */
async function start() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      const ok = await navigator.storage.persisted();
      if (!ok) await navigator.storage.persist();   // 記録を勝手に消さないように頼む
    }
  } catch (e) {}
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js?v=2').catch(e => console.warn('SW', e));
  }
  route();
}
start();
