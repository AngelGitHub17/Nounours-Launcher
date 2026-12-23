// NounoursLauncher — Quoi de neuf, notifications, état des services, palette Ctrl+K,
// pièces et codes cadeaux, raccourcis, réparation et nettoyage.
import { LS, loadNews, meCoins, redeemCode, statsEvent } from './api.js';

let C; // contexte fourni par main.js (état, rendu, outils)

export function setupExtras(ctx) {
  C = ctx;
  C.state.news = LS.get(`nl.news.${C.state.platform}.${C.state.channel}`) || null;
  C.state.statusLog = [];
  C.state.paletteSel = 0;
  bindPalette();
  bindCoins();
  setInterval(checkSoonNotifications, 60 * 1000);
}

const $ = (s, el = document) => el.querySelector(s);
const esc = s => C.esc(s);
const ago = iso => {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'hier' : d < 30 ? `il y a ${d} jours` : new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
};
const shortDate = iso => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

// ---------- Notifications système ----------

export const NOTIFY_DEFAULTS = { releases: true, upcoming: true, updates: true, services: true, news: true };
const notifyPrefs = () => ({ ...NOTIFY_DEFAULTS, ...(C.prefs.notify || {}) });

let notifyApi = null;
async function notifyReady() {
  if (C.isTauri) {
    notifyApi ??= await import('@tauri-apps/plugin-notification');
    if (await notifyApi.isPermissionGranted()) return true;
    return (await notifyApi.requestPermission()) === 'granted';
  }
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}

/** Notification système (type : releases | upcoming | updates | services | news) */
export async function notify(type, title, body = '') {
  if (!notifyPrefs()[type]) return;
  try {
    if (!(await notifyReady())) return;
    if (C.isTauri) notifyApi.sendNotification({ title, body });
    else new Notification(title, { body, icon: '/logo.png' });
  } catch (e) { console.warn('notification', e); }
}

/** Retient ce qui a déjà été signalé ; au tout premier passage on ne signale rien (pas d'avalanche) */
function firstTimeSeen(key, ids) {
  const seen = LS.get(key);
  if (seen === null) { LS.set(key, ids.slice(-300)); return []; }
  const fresh = ids.filter(id => !seen.includes(id));
  if (fresh.length) LS.set(key, [...seen, ...fresh].slice(-300));
  return fresh;
}

function checkNewsNotifications(n) {
  const recent = firstTimeSeen('nl.seen.releases', n.recent.map(r => r.release_id));
  const items = n.recent.filter(r => recent.includes(r.release_id)).slice(0, 3);
  for (const r of items) notify('releases', `${r.name} ${r.label || 'v' + r.version} est sorti`, r.access?.allowed === false ? 'Version verrouillée : ouvre le launcher pour la débloquer.' : 'Disponible dans NounoursLauncher.');
  const ann = firstTimeSeen('nl.seen.announcements', n.announcements.map(a => a.id));
  for (const a of n.announcements.filter(a => ann.includes(a.id)).slice(0, 2)) notify('news', a.title, (a.body || '').slice(0, 180));
}

function checkSoonNotifications() {
  const n = C.state.news;
  if (!n?.upcoming) return;
  const done = LS.get('nl.seen.soon', []);
  for (const r of n.upcoming) {
    const left = Date.parse(r.date) - Date.now();
    const key = `${r.release_id}`;
    if (left > 0 && left <= 60 * 60 * 1000 && !done.includes(key)) {
      done.push(key);
      notify('upcoming', `${r.name} ${r.label || 'v' + r.version} sort bientôt`, `Sortie à ${new Date(r.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`);
    }
  }
  LS.set('nl.seen.soon', done.slice(-100));
}

/** Appelé après chaque actualisation de l'état des services : alerte quand un service tombe ou revient */
export function onStatus(prev, next) {
  const hadPrev = Object.keys(prev || {}).length > 0;
  for (const [slug, s] of Object.entries(next)) {
    const before = prev?.[slug];
    if (!hadPrev || !before || before.up === s.up) continue;
    const p = C.state.projects.find(x => x.slug === slug);
    const name = p?.name || slug;
    C.state.statusLog.unshift({ slug, name, up: s.up, at: new Date().toISOString() });
    notify('services', s.up ? `${name} est de retour` : `${name} est hors ligne`, s.up ? 'Le service répond à nouveau.' : 'Le service ne répond plus.');
  }
  C.state.statusLog = C.state.statusLog.slice(0, 30);
  if (C.state.view === 'status') C.renderGrid();
}

// ---------- Quoi de neuf ----------

export async function refreshNews() {
  try {
    const n = await loadNews(C.state.platform, C.state.channel);
    C.state.news = n;
    if (!n.offline) checkNewsNotifications(n);
  } catch (e) { console.warn('news', e); }
  renderBanner();
  if (C.state.view === 'news') C.renderGrid();
  C.renderNav();
}

/** Bandeau en haut du launcher (annonces cochées « bandeau ») */
export function renderBanner() {
  const box = $('#banner');
  if (!box) return;
  const hidden = LS.get('nl.banner.hidden', []);
  const a = (C.state.news?.announcements || []).find(x => x.banner && !hidden.includes(x.id));
  box.classList.toggle('hidden', !a);
  if (!a) return;
  box.className = `banner lvl-${a.level}`;
  box.innerHTML = `<span class="b-ic">${LEVEL_ICON[a.level] || '📢'}</span>
    <div class="b-txt"><b>${esc(a.title)}</b>${a.body ? ` <span>${esc(a.body.split('\n')[0].slice(0, 160))}</span>` : ''}</div>
    ${a.project ? `<button class="btn sm ghost" data-detail="${esc(a.project)}">Voir</button>` : ''}
    <button class="iconbtn" data-banner-hide="${a.id}" title="Masquer">✕</button>`;
}

const LEVEL_ICON = { info: '📢', success: '🎉', warning: '⚠️', maintenance: '🛠️' };
const LEVEL_NAME = { info: 'Info', success: 'Bonne nouvelle', warning: 'Attention', maintenance: 'Maintenance' };

function projectOf(slug) { return C.state.projects.find(p => p.slug === slug); }

export function newsHtml() {
  const n = C.state.news;
  if (!n) return `<div class="grid">${'<div class="card skeleton"></div>'.repeat(4)}</div>`;
  const upd = C.pendingUpdates();
  let h = '';
  if (n.offline) h += `<p class="hint">📡 Hors ligne : voici les dernières nouvelles connues.</p>`;
  if (upd.length) {
    h += `<div class="news-cta"><div><b>${upd.length} mise${upd.length > 1 ? 's' : ''} à jour disponible${upd.length > 1 ? 's' : ''}</b>
      <span class="muted">${upd.map(p => esc(p.name)).join(', ')}</span></div><button class="btn primary" data-update-all>Tout mettre à jour</button></div>`;
  }
  if (n.announcements.length) {
    h += `<h2 class="section">📢 Annonces</h2><div class="news-list">${n.announcements.map(a => `
      <article class="ann lvl-${a.level}">
        <div class="ann-h"><span class="ann-ic">${LEVEL_ICON[a.level]}</span><b>${esc(a.title)}</b>
          <span class="chip">${LEVEL_NAME[a.level]}</span>${a.project_name ? `<button class="chip link" data-detail="${esc(a.project)}">${esc(a.project_name)}</button>` : ''}
          <span class="muted small grow-left">${ago(a.starts_at)}</span></div>
        ${a.body ? `<div class="md">${C.md(a.body)}</div>` : ''}
      </article>`).join('')}</div>`;
  }
  if (n.maintenance.length) {
    h += `<h2 class="section">🛠️ En maintenance</h2><div class="news-list">${n.maintenance.map(m => `
      <article class="ann lvl-maintenance" data-detail="${esc(m.slug)}">
        <div class="ann-h">${C.iconHtml({ name: m.name, icon: m.icon, accent: m.accent }, 'pic xs')}<b>${esc(m.name)}</b>
        <span class="muted">${esc(m.message || 'Maintenance en cours')}</span></div></article>`).join('')}</div>`;
  }
  if (n.upcoming.length) {
    h += `<h2 class="section">⏳ Bientôt</h2><div class="news-grid">${n.upcoming.map(r => `
      <article class="rel-card soon" data-detail="${esc(r.slug)}" style="--acc:${esc(r.accent || '#4aa8ff')}">
        ${C.iconHtml({ name: r.name, icon: r.icon, accent: r.accent })}
        <div class="rc-body"><b>${esc(r.name)}</b><span>${esc(r.label || 'v' + r.version)}${r.channel === 'beta' ? ' · bêta' : ''}</span>
          <span class="muted small">${esc(C.dateFr(r.date))}</span></div>
        <div class="cd" data-cd="${esc(r.date)}">${C.countdown(r.date)}</div>
      </article>`).join('')}</div>`;
  }
  h += `<h2 class="section">✨ Récemment sortis</h2>`;
  h += n.recent.length ? `<div class="news-grid">${n.recent.map(r => {
      const p = projectOf(r.slug);
      const inst = C.state.installed[r.slug];
      const isNew = inst && C.cmpVer(r.version, inst.version) > 0;
      const locked = r.access && !r.access.allowed;
      return `<article class="rel-card" data-detail="${esc(r.slug)}" style="--acc:${esc(r.accent || '#4aa8ff')}">
        ${C.iconHtml({ name: r.name, icon: r.icon, accent: r.accent })}
        <div class="rc-body"><b>${esc(r.name)}</b><span>${esc(r.label || 'v' + r.version)}${r.channel === 'beta' ? ' · bêta' : ''}${locked ? ' · 🔒' : ''}</span>
          <span class="muted small">${ago(r.date)}</span></div>
        ${isNew && p ? `<button class="btn sm primary" data-act="install" data-slug="${esc(r.slug)}">Mettre à jour</button>` : inst && !isNew && inst.version === r.version ? '<span class="chip mine">installée</span>' : ''}
        ${r.notes ? `<div class="rc-notes md">${C.md(r.notes.split('\n').slice(0, 6).join('\n'))}</div>` : ''}
      </article>`;
    }).join('')}</div>`
    : `<div class="empty small-empty"><p>Aucune sortie ces deux derniers mois.</p></div>`;
  return `<div class="news-view">${h}</div>`;
}

// ---------- État des services ----------

export function statusHtml() {
  const list = C.state.projects.filter(p => p.has_status);
  if (!list.length) return `<div class="empty"><div class="big">📡</div><h2>Aucun service suivi</h2><p>Les services avec une adresse de vérification apparaissent ici.</p></div>`;
  const rows = list.map(p => {
    const s = C.state.status[p.slug];
    const up = s?.up;
    const mc = s?.minecraft;
    return `<article class="svc ${s ? (up ? 'up' : 'down') : 'unknown'}" data-detail="${esc(p.slug)}">
      ${C.iconHtml(p)}
      <div class="svc-body"><b>${esc(p.name)}</b>
        <span class="muted small">${s ? (up ? `En ligne${s.ms != null ? ` · ${s.ms} ms` : ''}` : 'Hors ligne') : 'Vérification…'}${p.maintenance ? ' · 🛠️ maintenance' : ''}</span>
        ${mc ? `<span class="small">⛏️ ${mc.online}/${mc.max} joueur${mc.max > 1 ? 's' : ''}${mc.version ? ` · ${esc(mc.version)}` : ''}</span>` : ''}
        ${mc?.players?.length ? `<span class="muted small">${mc.players.map(esc).join(', ')}</span>` : ''}
      </div>
      <span class="svc-dot"></span>
    </article>`;
  }).join('');
  const log = C.state.statusLog.length ? `<h2 class="section">Changements depuis l'ouverture</h2><div class="svc-log">${C.state.statusLog.map(l =>
    `<div><span class="dot ${l.up ? 'ok' : 'bad'}"></span><b>${esc(l.name)}</b> ${l.up ? 'est revenu' : 'est tombé'} <span class="muted">${new Date(l.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span></div>`).join('')}</div>` : '';
  const down = list.filter(p => C.state.status[p.slug] && !C.state.status[p.slug].up).length;
  return `<div class="svc-head ${down ? 'warn' : 'ok'}"><span class="svc-big">${down ? '⚠️' : '✅'}</span><div><b>${down ? `${down} service${down > 1 ? 's' : ''} hors ligne` : 'Tous les services fonctionnent'}</b>
    <span class="muted small">Vérifié toutes les minutes · alerte quand un service tombe ou revient (Réglages → Notifications)</span></div></div>
    <div class="svc-list">${rows}</div>${log}`;
}

// ---------- Palette de commandes (Ctrl+K) ----------

function paletteItems() {
  const s = C.state;
  const actions = [
    ['✨', 'Quoi de neuf', 'Annonces et dernières sorties', () => C.goView('news')],
    ['📡', 'État des services', 'Serveur Minecraft, sites, TV', () => C.goView('status')],
    ['⟳', 'Actualiser le catalogue', 'F5', () => { C.refreshCatalog(); C.refreshStatus(); refreshNews(); }],
    ...(C.pendingUpdates().length ? [['⬆️', `Tout mettre à jour (${C.pendingUpdates().length})`, C.pendingUpdates().map(p => p.name).join(', '), () => C.updateAll()]] : []),
    ['⚙️', 'Réglages', 'Apparence, notifications, mises à jour', () => C.openSettings()],
    ['🔄', 'Vérifier les mises à jour du launcher', '', () => C.checkUpdate(true)],
    [s.user ? '👤' : '🔑', s.user ? 'Mon compte' : 'Se connecter avec NounoursAccount', s.user ? `${s.user.coins} pièces` : '', () => C.openAccount()],
    ...(s.user ? [['🪙', 'Mes pièces et déblocages', 'Historique du compte', () => openCoins('history')], ['🎁', 'Utiliser un code cadeau', '', () => openCoins('redeem')]] : []),
    ...(C.isAdmin() ? [['🛠', 'Administration', 'Versions en attente, annonces, codes, stats', () => C.goView('admin')], ['🗂', 'Ouvrir le panel complet', '', () => C.openAdminPanel('')]] : []),
    ...(C.canInstall() ? s.projects.filter(p => p.minecraft).map(p => ['⛏️', `Jouer sur ${p.name}`, `${p.minecraft.address} · serveur + pack de ressources`, () => playMinecraft(p)]) : []),
    ['★', 'Favoris', '', () => C.goView('fav')],
    ...(C.canInstall() ? [['📦', 'Mes applis', '', () => C.goView('mine')]] : []),
  ].map(([ic, label, sub, run]) => ({ ic, label, sub, run, kind: 'Action' }));
  const projects = s.projects.map(p => ({
    ic: C.TYPES[p.type]?.icon || '📁', label: p.name, sub: p.short_desc || '', kind: C.TYPES[p.type]?.one || 'Projet',
    keys: [p.slug, ...(p.tags || [])].join(' '), run: () => C.openDetail(p.slug),
    extra: C.state.installed[p.slug] && C.canInstall() ? { label: 'Lancer', run: () => C.launchProject(p) } : null,
  }));
  const versions = (s.news?.recent || []).map(r => ({
    ic: '🏷️', label: `${r.name} ${r.label || 'v' + r.version}`, sub: `sortie ${ago(r.date)}`, kind: 'Version', run: () => C.openDetail(r.slug),
  }));
  return [...actions, ...projects, ...versions];
}

function norm(t) { return (t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }

function renderPalette() {
  const q = norm($('#paletteInput').value.trim());
  const all = paletteItems();
  const words = q.split(/\s+/).filter(Boolean);
  let list = !words.length ? all.filter(i => i.kind === 'Action').concat(all.filter(i => i.kind !== 'Action' && i.kind !== 'Version').slice(0, 8))
    : all.map(i => {
        const hay = norm(`${i.label} ${i.sub} ${i.keys || ''} ${i.kind}`);
        if (!words.every(w => hay.includes(w))) return null;
        const score = (norm(i.label).startsWith(words[0]) ? 0 : 1) + (i.kind === 'Action' ? 0.5 : 0);
        return { ...i, score };
      }).filter(Boolean).sort((a, b) => a.score - b.score);
  list = list.slice(0, 40);
  C.state.paletteList = list;
  C.state.paletteSel = Math.min(C.state.paletteSel, Math.max(0, list.length - 1));
  $('#paletteList').innerHTML = list.length ? list.map((i, n) => `
    <div class="pal-item ${n === C.state.paletteSel ? 'sel' : ''}" data-pal="${n}">
      <span class="pal-ic">${i.ic}</span><span class="pal-txt"><b>${esc(i.label)}</b>${i.sub ? `<small>${esc(i.sub)}</small>` : ''}</span>
      <span class="pal-kind">${esc(i.kind)}</span>${i.extra ? `<button class="btn sm go" data-pal-extra="${n}">${esc(i.extra.label)}</button>` : ''}
    </div>`).join('') : `<div class="pal-empty">Aucun résultat pour « ${esc($('#paletteInput').value)} »</div>`;
  $('#paletteList .sel')?.scrollIntoView({ block: 'nearest' });
}

export function openPalette() {
  C.showOverlay('#palette');
  $('#paletteInput').value = '';
  C.state.paletteSel = 0;
  renderPalette();
  $('#paletteInput').focus();
}

function runPalette(n, extra = false) {
  const i = C.state.paletteList?.[n];
  if (!i) return;
  C.hideOverlays();
  (extra && i.extra ? i.extra.run : i.run)();
}

function bindPalette() {
  $('#paletteInput').addEventListener('input', () => { C.state.paletteSel = 0; renderPalette(); });
  $('#paletteInput').addEventListener('keydown', e => {
    const n = C.state.paletteList?.length || 0;
    if (e.key === 'ArrowDown') { e.preventDefault(); C.state.paletteSel = (C.state.paletteSel + 1) % Math.max(1, n); renderPalette(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); C.state.paletteSel = (C.state.paletteSel - 1 + n) % Math.max(1, n); renderPalette(); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(C.state.paletteSel, e.ctrlKey || e.metaKey); }
  });
  $('#paletteList').addEventListener('click', e => {
    const x = e.target.closest('[data-pal-extra]');
    if (x) { runPalette(+x.dataset.palExtra, true); return; }
    const it = e.target.closest('[data-pal]');
    if (it) runPalette(+it.dataset.pal);
  });
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  });
}

// ---------- Pièces et codes cadeaux ----------

export async function openCoins(tab = 'history') {
  if (!C.state.user) { C.openAccount(true); return; }
  C.state.coinsTab = tab;
  C.showOverlay('#coins');
  renderCoins();
  if (tab === 'redeem') setTimeout(() => $('#redeemInput')?.focus(), 30);
  if (tab === 'history') {
    try { C.state.coinsData = await meCoins(); } catch (e) { C.state.coinsData = { error: e.message }; }
    if (typeof C.state.coinsData.balance === 'number') C.setCoins(C.state.coinsData.balance);
    renderCoins();
  }
}

function renderCoins() {
  const t = C.state.coinsTab;
  document.querySelectorAll('#coinsTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  const box = $('#coinsBody');
  if (t === 'redeem') {
    box.innerHTML = `<p>Un code cadeau donne des pièces ou débloque une version. Ils sont distribués en live, sur Discord ou pendant les évènements NounoursCorp.</p>
      <form id="redeemForm" class="redeem"><input id="redeemInput" placeholder="XXXX-XXXX" autocomplete="off" spellcheck="false" maxlength="30"><button class="btn primary">Utiliser</button></form>
      <p id="redeemMsg" class="small"></p>`;
    return;
  }
  const d = C.state.coinsData;
  if (!d) { box.innerHTML = '<div class="card skeleton" style="height:120px"></div>'; return; }
  if (d.error) { box.innerHTML = `<p class="err">${esc(d.error)}</p>`; return; }
  box.innerHTML = `<div class="coins"><span>🪙</span><b>${d.balance}</b> pièces</div>
    <h3 class="section">Versions débloquées</h3>
    ${d.unlocked.length ? `<div class="mini-list">${d.unlocked.map(u => `<div data-detail="${esc(u.slug)}" class="mini-row link"><b>${esc(u.project)}</b> ${esc(u.name)}<span class="grow"></span><span class="muted small">${u.coins ? `${u.coins} 🪙` : '🎁 code'} · ${shortDate(u.at)}</span></div>`).join('')}</div>`
      : '<p class="muted small">Aucune pour l\'instant.</p>'}
    <h3 class="section">Mouvements</h3>
    ${d.log.length ? `<div class="mini-list">${d.log.map(l => `<div class="mini-row"><span class="amt ${l.amount >= 0 ? 'plus' : 'minus'}">${l.amount >= 0 ? '+' : ''}${l.amount}</span><span>${esc(l.reason || l.source || '—')}</span><span class="grow"></span><span class="muted small">${l.at ? shortDate(l.at) : ''}</span></div>`).join('')}</div>`
      : '<p class="muted small">Aucun mouvement enregistré.</p>'}`;
}

function bindCoins() {
  $('#coinsTabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (b) openCoins(b.dataset.tab);
  });
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'redeemForm') return;
    e.preventDefault();
    const code = $('#redeemInput').value.trim();
    const msg = $('#redeemMsg');
    if (!code) return;
    msg.className = 'small'; msg.textContent = 'Vérification…';
    try {
      const r = await redeemCode(code);
      msg.className = 'small ok'; msg.textContent = '🎉 ' + r.message;
      C.setCoins(r.balance);
      C.toast(r.message);
      $('#redeemInput').value = '';
      if (r.kind === 'release') { await C.refreshCatalog({ silent: true }); }
    } catch (err) { msg.className = 'small err'; msg.textContent = err.message; }
  });
}

// ---------- Raccourcis, réparation, nettoyage ----------

export async function createShortcut(p) {
  try { const where = await C.call('create_shortcut', { slug: p.slug }); C.toast(`Raccourci ${p.name} créé ${where}`); }
  catch (e) { C.toast(String(e), 'err'); }
}

/** Réinstalle la version installée (fichiers abîmés, appli qui ne démarre plus) */
export async function repairProject(p) {
  const inst = C.state.installed[p.slug];
  if (!inst) return;
  const rels = C.state.releases[p.slug] || [];
  const r = rels.find(x => x.version === inst.version);
  const a = r && C.pickAsset(r);
  const pick = a ? { rel: r, asset: a } : C.bestAsset(p);
  if (!pick) { C.toast('Aucun fichier disponible pour réparer cette appli', 'err'); return; }
  if (!confirm(`Réparer ${p.name} ? La version ${pick.rel.label || pick.rel.version} sera retéléchargée et réinstallée.`)) return;
  await C.installProject(p, { pick });
}

export async function renderDownloadsSize() {
  const el = $('#dlSize');
  if (!el || !C.canInstall()) return;
  try { el.textContent = fmtBytes(await C.call('downloads_size')); } catch { el.textContent = '—'; }
}

export async function cleanDownloads() {
  if (Object.keys(C.state.progress).length) { C.toast('Attends la fin des installations en cours', 'err'); return; }
  try { const n = await C.call('clean_downloads'); C.toast(n ? `${fmtBytes(n)} libérés` : 'Rien à nettoyer'); renderDownloadsSize(); }
  catch (e) { C.toast(String(e), 'err'); }
}

function fmtBytes(n) {
  if (!n) return '0 o';
  const u = ['o', 'Ko', 'Mo', 'Go']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0).replace('.', ',')} ${u[i]}`;
}

// ---------- Jouer sur un serveur Minecraft en un clic (NSDKPlus) ----------

/**
 * 1. installe / met à jour le pack de ressources du catalogue (PandorPacks) ;
 * 2. ajoute le serveur en tête de « Multijoueur » et active le pack ;
 * 3. ouvre Minecraft.
 */
export async function playMinecraft(p) {
  const addr = p.minecraft?.address;
  if (!addr) return;
  const pack = C.state.projects.find(x => x.type === 'pack');
  let packFile = null, packPrefix = null;
  if (pack) {
    const b = C.bestAsset(pack);
    const inst = C.state.installed[pack.slug];
    if (b && (!inst || C.cmpVer(b.rel.version, inst.version) > 0)) {
      C.toast(`Installation de ${pack.name} ${b.rel.label || b.rel.version}…`);
      await C.installProject(pack, { quiet: true, pick: b });
    } else if (!b && !inst && pack.latest?.[C.state.platform]?.access?.allowed === false) {
      C.toast(`${pack.name} est verrouillé : le serveur se lancera sans le pack`, 'err');
    }
    const now = C.state.installed[pack.slug];
    if (now?.launch) {
      packFile = now.launch.split(/[\\/]/).pop();
      packPrefix = (packFile.match(/^(.*?)V\d/) || [])[1] || null; // « PandorPacks » : retire les anciennes versions
    }
  }
  try {
    const r = await C.call('play_minecraft', { req: { server_name: p.name, address: addr, pack_file: packFile, pack_prefix: packPrefix } });
    statsEvent('launch', p.slug, null, C.state.platform);
    if (r.launch_error) C.toast(`${p.name} est ajouté dans Minecraft (Multijoueur). ${r.launch_error}`, 'err');
    else C.toast(`${r.launcher} s'ouvre : clique sur Jouer → Multijoueur → ${p.name}${r.pack ? ` (pack ${pack.name} activé)` : ''}`);
  } catch (e) { C.toast(String(e), 'err'); }
}

export { statsEvent };
