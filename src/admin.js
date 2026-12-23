// NounoursLauncher — administration depuis le launcher (comptes admin NounoursAccount)
// Onglets : versions en attente, annonces, codes cadeaux, statistiques, bêta/testeurs,
// nouveau projet depuis GitHub, maintenance, Discord.
import { adminCall } from './api.js';

let C;
const $ = (s, el = document) => el.querySelector(s);
const esc = s => C.esc(s);

export const ADMIN_TABS = [
  ['pending', '⏳', 'À valider'],
  ['announce', '📢', 'Annonces'],
  ['codes', '🎁', 'Codes cadeaux'],
  ['stats', '📊', 'Statistiques'],
  ['testers', '🧪', 'Bêta & testeurs'],
  ['new', '➕', 'Nouveau projet'],
  ['maint', '🛠️', 'Maintenance'],
  ['discord', '💬', 'Discord'],
];

export function setupAdmin(ctx) {
  C = ctx;
  C.state.adm = { tab: 'pending', data: {}, statsDays: 30, testersSlug: null };
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('change', onChange);
}

const A = () => C.state.adm;
const projectOptions = (sel = '', withNone = true) =>
  (withNone ? '<option value="">— Aucun —</option>' : '') +
  C.state.projects.slice().sort((a, b) => a.name.localeCompare(b.name, 'fr')).map(p => `<option value="${esc(p.slug)}" ${p.slug === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
const localNow = (plusMin = 0) => { const d = new Date(Date.now() + plusMin * 60000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const dt = iso => iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '';

export function adminViewHtml() {
  const t = A().tab;
  const tabs = `<div class="adm-tabs">${ADMIN_TABS.map(([k, ic, label]) =>
    `<button class="${k === t ? 'on' : ''}" data-adm-tab="${k}">${ic} ${label}${k === 'pending' && C.state.admin.pending.length ? ` <span class="count upd">${C.state.admin.pending.length}</span>` : ''}</button>`).join('')}
    <span class="grow"></span><button class="btn sm ghost" data-admin-panel="">🗂 Panel complet</button></div>`;
  const body = {
    pending: () => C.adminPendingHtml(),
    announce: announceHtml, codes: codesHtml, stats: statsHtml, testers: testersHtml,
    new: newHtml, maint: maintHtml, discord: discordHtml,
  }[t]();
  return `<div class="admin-view">${tabs}${body}</div>`;
}

async function load(tab, force = false) {
  const d = A().data;
  if (d[tab] && !force) return;
  try {
    if (tab === 'announce') d.announce = (await adminCall('announcements')).announcements;
    if (tab === 'codes') {
      d.codes = (await adminCall('codes')).codes;
      if (!d.releases) d.releases = await releaseList();
    }
    if (tab === 'stats') d.stats = await adminCall('stats', { days: A().statsDays });
    if (tab === 'testers' && A().testersSlug) d.testers = await adminCall('testers', { slug: A().testersSlug });
    if (tab === 'discord') d.discord = await adminCall('settings');
    if (tab === 'maint' || tab === 'new') d.projects = (await adminCall('projects')).projects;
  } catch (e) { d[tab] = { error: e.message }; }
  if (A().tab === tab && C.state.view === 'admin') C.renderGrid();
}

async function releaseList() {
  const { projects } = await adminCall('projects');
  const out = [];
  for (const p of projects) for (const r of p.releases) if (r.published) out.push({ id: r.id, label: `${p.name} ${r.label || 'v' + r.version}${r.lock_coins ? ` (${r.lock_coins} 🪙)` : r.lock_login ? ' (🔒)' : ''}` });
  return out;
}

export function switchTab(tab) {
  A().tab = tab;
  C.renderGrid();
  if (tab === 'pending') C.loadAdmin(); else load(tab);
}

const err = x => x && x.error ? `<p class="err">${esc(x.error)}</p>` : '';
const loading = '<div class="card skeleton" style="height:90px"></div>';

// ---------- Annonces ----------

function announceHtml() {
  const list = A().data.announce;
  const e = A().editAnn || {};
  if (!list) { load('announce'); }
  return `<form id="annForm" class="adm-form">
      <h3>${e.id ? 'Modifier l\'annonce' : 'Nouvelle annonce'}</h3>
      <input type="hidden" name="id" value="${e.id || ''}">
      <div class="row2"><label>Titre<input name="title" maxlength="120" required value="${esc(e.title || '')}" placeholder="Maintenance du serveur ce soir"></label>
        <label>Type<select name="level">${[['info', '📢 Info'], ['success', '🎉 Bonne nouvelle'], ['warning', '⚠️ Attention'], ['maintenance', '🛠️ Maintenance']].map(([v, l]) => `<option value="${v}" ${e.level === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      <label>Texte <span class="muted small">(Markdown)</span><textarea name="body" rows="4" placeholder="Le serveur NSDKPlus redémarre à 22 h pour la mise à jour.">${esc(e.body || '')}</textarea></label>
      <div class="row3"><label>Projet concerné<select name="slug">${projectOptions(e.project || '')}</select></label>
        <label>Début <span class="muted small">(vide = maintenant)</span><input type="datetime-local" name="starts_local" value="${esc(e.starts_local || '')}"></label>
        <label>Fin <span class="muted small">(vide = jamais)</span><input type="datetime-local" name="ends_local" value="${esc(e.ends_local || '')}"></label></div>
      <div class="row-checks"><label class="toggle"><input type="checkbox" name="banner" ${e.banner ? 'checked' : ''}> Bandeau en haut du launcher</label>
        <label class="toggle"><input type="checkbox" name="discord" ${e.discord ? 'checked' : ''} ${e.posted ? 'disabled' : ''}> Publier aussi sur Discord${e.posted ? ' (déjà fait)' : ''}</label></div>
      <div class="row-btns"><button class="btn primary">${e.id ? 'Enregistrer' : 'Publier l\'annonce'}</button>${e.id ? '<button type="button" class="btn ghost" data-ann-cancel>Annuler</button>' : ''}</div>
    </form>
    <h3 class="section">Annonces</h3>
    ${!list ? loading : err(list) || (list.length ? `<div class="mini-list">${list.map(a => `
      <div class="mini-row"><span>${({ info: '📢', success: '🎉', warning: '⚠️', maintenance: '🛠️' })[a.level]}</span>
        <b>${esc(a.title)}</b>${a.project_name ? `<span class="chip">${esc(a.project_name)}</span>` : ''}${a.banner ? '<span class="chip">bandeau</span>' : ''}${a.posted ? '<span class="chip">Discord ✓</span>' : ''}
        <span class="chip ${a.active ? 'mine' : ''}">${a.active ? 'en ligne' : (a.starts_at && Date.parse(a.starts_at) > Date.now() ? 'programmée' : 'terminée')}</span>
        <span class="grow"></span><span class="muted small">${dt(a.starts_at)}${a.ends_at ? ' → ' + dt(a.ends_at) : ''}</span>
        <button class="btn sm ghost" data-ann-edit="${a.id}">Modifier</button>
        ${a.active ? `<button class="btn sm ghost" data-ann-end="${a.id}">Terminer</button>` : ''}
        <button class="btn sm ghost danger" data-ann-del="${a.id}">✕</button></div>`).join('')}</div>` : '<p class="muted">Aucune annonce.</p>')}`;
}

// ---------- Codes cadeaux ----------

function codesHtml() {
  const d = A().data;
  if (!d.codes) load('codes');
  const made = A().madeCodes;
  return `<form id="codeForm" class="adm-form">
      <h3>Créer des codes</h3>
      <div class="row3"><label>Le code donne<select name="kind"><option value="coins">🪙 des pièces</option><option value="release">🔓 une version débloquée</option></select></label>
        <label class="k-coins">Pièces<input type="number" name="coins" min="1" value="100"></label>
        <label class="k-release hidden">Version<select name="release_id">${(Array.isArray(d.releases) ? d.releases : []).map(r => `<option value="${r.id}">${esc(r.label)}</option>`).join('')}</select></label></div>
      <div class="row3"><label>Utilisations par code<input type="number" name="max_uses" min="0" value="1"><small class="muted">0 = illimité (une fois par compte)</small></label>
        <label>Nombre de codes<input type="number" name="count" min="1" max="100" value="1"></label>
        <label>Expire le <span class="muted small">(facultatif)</span><input type="datetime-local" name="expires_local"></label></div>
      <div class="row2"><label>Note <span class="muted small">(pour toi)</span><input name="note" maxlength="120" placeholder="Live du 23 décembre"></label>
        <label>Code personnalisé <span class="muted small">(facultatif, ex. NOEL2026)</span><input name="code" maxlength="24" placeholder="généré au hasard"></label></div>
      <div class="row-btns"><button class="btn primary">Créer</button></div>
      ${made ? `<div class="made-codes"><b>Codes créés :</b> ${made.map(c => `<code>${esc(c)}</code>`).join(' ')} <button type="button" class="btn sm" data-copy="${esc(made.join('\n'))}">Copier</button></div>` : ''}
    </form>
    <h3 class="section">Codes</h3>
    ${!d.codes ? loading : err(d.codes) || (d.codes.length ? `<div class="mini-list">${d.codes.map(c => `
      <div class="mini-row"><code class="code">${esc(c.code)}</code>
        <span>${c.kind === 'coins' ? `🪙 ${c.coins} pièces` : `🔓 ${esc(c.release || '?')}`}</span>
        <span class="chip ${c.max_uses && c.uses >= c.max_uses ? '' : 'mine'}">${c.uses}/${c.max_uses || '∞'}</span>
        ${c.expires_at ? `<span class="muted small">expire ${dt(c.expires_at)}</span>` : ''}
        ${c.note ? `<span class="muted small">${esc(c.note)}</span>` : ''}
        <span class="grow"></span>${c.used_by ? `<span class="muted small" title="${esc(c.used_by)}">👤 ${esc(c.used_by.split(', ').slice(0, 3).join(', '))}</span>` : ''}
        <button class="btn sm ghost" data-copy="${esc(c.code)}">Copier</button><button class="btn sm ghost danger" data-code-del="${esc(c.raw)}">✕</button></div>`).join('')}</div>` : '<p class="muted">Aucun code pour l\'instant.</p>')}`;
}

// ---------- Statistiques ----------

function statsHtml() {
  const s = A().data.stats;
  if (!s) load('stats');
  const days = A().statsDays;
  const head = `<div class="row-btns"><span class="muted">Période :</span>${[7, 30, 90, 365].map(n => `<button class="btn sm ${n === days ? 'primary' : 'ghost'}" data-stats-days="${n}">${n === 365 ? '1 an' : n + ' jours'}</button>`).join('')}</div>`;
  if (!s) return head + loading;
  if (s.error) return head + err(s);
  const t = s.totals;
  const tiles = [['📱', t.active_devices_7d, 'appareils actifs (7 j)'], ['⬇️', t.installs, 'installations'], ['⬆️', t.updates, 'mises à jour'],
    ['🌐', t.downloads_web, 'téléchargements web'], ['▶️', t.launches, 'lancements'], ['🪙', t.coins_spent, 'pièces dépensées'], ['🎁', t.codes_used, 'codes utilisés']];
  const max = Math.max(1, ...s.series.map(x => x.dl + x.launch));
  const W = 640, H = 120, bw = W / s.series.length;
  const bars = s.series.map((x, i) => {
    const h1 = (x.dl / max) * (H - 14), h2 = (x.launch / max) * (H - 14);
    return `<g><title>${new Date(x.day).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} : ${x.dl} installation(s)/téléchargement(s), ${x.launch} lancement(s)</title>
      <rect x="${i * bw + 1}" y="${H - h1 - h2}" width="${Math.max(1, bw - 2)}" height="${h2}" class="b-launch"/>
      <rect x="${i * bw + 1}" y="${H - h1}" width="${Math.max(1, bw - 2)}" height="${h1}" class="b-dl"/></g>`;
  }).join('');
  const pfMax = Math.max(1, ...s.platforms.map(p => p.devices));
  return head + `<div class="tiles">${tiles.map(([ic, n, l]) => `<div class="tile"><span>${ic}</span><b>${n}</b><small>${l}</small></div>`).join('')}</div>
    <h3 class="section">Activité par jour</h3>
    <div class="chart"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}</svg>
      <div class="legend"><span><i class="b-dl"></i>installations et téléchargements</span><span><i class="b-launch"></i>lancements</span></div></div>
    <h3 class="section">Par projet</h3>
    ${s.projects.length ? `<table class="stats-table"><thead><tr><th>Projet</th><th>Install.</th><th>MAJ</th><th>Web</th><th>Lancements</th><th>Appareils</th><th>Déblocages</th></tr></thead><tbody>
      ${s.projects.map(p => `<tr><td>${esc(p.name)}</td><td>${p.install}</td><td>${p.update}</td><td>${p.download}</td><td>${p.launch}</td><td>${p.devices}</td><td>${p.unlock ? `${p.unlock} (${p.coins || 0} 🪙)` : '—'}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">Pas encore de données : elles arrivent avec la version 0.4 du launcher.</p>'}
    <div class="row2 top">
      <div><h3 class="section">Systèmes</h3>${s.platforms.map(p => `<div class="hbar"><span>${esc(C.PLATFORM_NAMES[p.platform] || p.platform)}</span><i style="width:${(p.devices / pfMax) * 100}%"></i><b>${p.devices}</b></div>`).join('') || '<p class="muted small">—</p>'}</div>
      <div><h3 class="section">Versions installées</h3>${Object.values(s.installed_versions).map(p => `<div class="mini-row"><b>${esc(p.name)}</b><span class="grow"></span>${p.versions.slice(0, 4).map(v => `<span class="chip">v${esc(v.version || '?')} · ${v.devices}</span>`).join('')}</div>`).join('') || '<p class="muted small">—</p>'}</div>
    </div>`;
}

// ---------- Bêta & testeurs ----------

function testersHtml() {
  const slug = A().testersSlug;
  const d = A().data.testers;
  return `<div class="adm-form"><p class="muted">En mode « testeurs », les versions bêta d'un projet ne vont qu'aux comptes choisis (ils les reçoivent même en canal stable). Les autres restent sur la version stable.</p>
    <label>Projet<select id="testersProject"><option value="">— Choisir —</option>${projectOptions(slug || '', false)}</select></label>
    ${!slug ? '' : !d ? loading : err(d) || `
      <div class="seg" style="margin:10px 0"><button class="${d.beta_mode === 'public' ? 'on' : ''}" data-beta-mode="public">Bêta pour tous (canal bêta)</button><button class="${d.beta_mode === 'testers' ? 'on' : ''}" data-beta-mode="testers">Bêta réservée aux testeurs</button></div>
      <form id="testerForm" class="redeem"><input name="user" placeholder="Pseudo, e-mail ou n° de compte NounoursAccount"><button class="btn primary">Ajouter</button></form>
      ${d.testers.length ? `<div class="mini-list">${d.testers.map(u => `<div class="mini-row">🧪 <b>${esc(u.name)}</b><span class="muted small">@${esc(u.username || '')}</span><span class="grow"></span><button class="btn sm ghost danger" data-tester-del="${u.id}">Retirer</button></div>`).join('')}</div>` : '<p class="muted small">Aucun testeur pour ce projet.</p>'}`}
  </div>`;
}

// ---------- Nouveau projet depuis GitHub ----------

function newHtml() {
  const r = A().created;
  return `<form id="ghCreateForm" class="adm-form">
      <h3>Ajouter un projet depuis GitHub</h3>
      <p class="muted">Colle l'adresse du dépôt : le nom, la description, le site et les versions (avec leurs notes du CHANGELOG) sont repris automatiquement. Pour un dépôt privé, ajoute-le d'abord au jeton GitHub du serveur.</p>
      <label>Dépôt<input name="repo" required placeholder="https://github.com/AngelGitHub17/MonProjet"></label>
      <div class="row3"><label>Type<select name="type"><option value="">Deviné automatiquement</option>${Object.entries(C.TYPES).map(([k, v]) => `<option value="${k}">${v.icon} ${v.one}</option>`).join('')}</select></label>
        <label>Visible par<select name="visibility"><option value="public">Tout le monde</option><option value="members">Comptes connectés</option><option value="private">Admins seulement</option></select></label>
        <label>Identifiant <span class="muted small">(facultatif)</span><input name="slug" placeholder="mon-projet"></label></div>
      <div class="row-btns"><button class="btn primary">Créer le projet</button></div>
      ${r ? `<div class="made-codes">✅ <b>${esc(r.name)}</b> créé (${esc(C.TYPES[r.type]?.one || r.type)}) · ${r.import?.releases ?? 0} version(s) importée(s)${r.private ? ' · dépôt privé' : ''}
        <button type="button" class="btn sm" data-admin-panel="${esc(r.slug)}">Compléter dans le panel (icône, couleur…)</button></div>` : ''}
    </form>`;
}

// ---------- Maintenance ----------

function maintHtml() {
  const ps = A().data.projects;
  if (!ps) load('maint');
  return `<p class="muted">Un projet en maintenance affiche un badge et ton message dans le launcher (fiche, accueil, état des services).</p>
    ${!ps ? loading : err(ps) || `<div class="mini-list">${ps.filter(p => p.type !== 'launcher').map(p => `
      <form class="mini-row maint-row" data-maint="${esc(p.slug)}">
        <b>${esc(p.name)}</b><span class="grow"></span>
        <input name="message" placeholder="Message (facultatif)" value="${esc(p.maintenance_msg || '')}" maxlength="255">
        <label class="toggle"><input type="checkbox" name="on" ${+p.maintenance ? 'checked' : ''}> Maintenance</label>
        <button class="btn sm">Enregistrer</button></form>`).join('')}</div>`}`;
}

// ---------- Discord ----------

function discordHtml() {
  const s = A().data.discord;
  if (!s) load('discord');
  return `<form id="discordForm" class="adm-form">
      <h3>Annonces sur Discord</h3>
      <p class="muted">Chaque nouvelle version publique est annoncée dans un salon Discord (avec l'icône, les notes et le prix s'il y en a un), ainsi que les annonces cochées « Discord ».
      Dans Discord : Paramètres du salon → Intégrations → Webhooks → Nouveau webhook → Copier l'URL.</p>
      <p>${!s ? '…' : s.discord ? '✅ Un webhook est configuré.' : '⚪ Aucun webhook pour l\'instant.'}</p>
      <label>Adresse du webhook<input name="webhook" placeholder="https://discord.com/api/webhooks/…" autocomplete="off"></label>
      <div class="row-btns"><button class="btn primary">Enregistrer et tester</button>${s?.discord ? '<button type="button" class="btn ghost" data-discord-test>Envoyer un message de test</button><button type="button" class="btn ghost danger" data-discord-off>Désactiver</button>' : ''}</div>
      <p class="muted small">Les versions bêta, privées ou des projets où l'annonce est coupée ne sont jamais publiées.</p>
    </form>`;
}

// ---------- Événements ----------

async function act(fn, okMsg, reloadTab) {
  try {
    const r = await fn();
    if (okMsg) C.toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
    if (reloadTab) await load(reloadTab, true);
    return r;
  } catch (e) { C.toast(e.message, 'err'); return null; }
}

async function onClick(e) {
  const t = e.target;
  const tab = t.closest('[data-adm-tab]');
  if (tab) { switchTab(tab.dataset.admTab); return; }
  const cp = t.closest('[data-copy]');
  if (cp) { try { await navigator.clipboard.writeText(cp.dataset.copy); C.toast('Copié'); } catch { C.toast('Copie impossible', 'err'); } return; }
  const ed = t.closest('[data-ann-edit]');
  if (ed) { A().editAnn = A().data.announce.find(a => a.id === +ed.dataset.annEdit); C.renderGrid(); return; }
  if (t.closest('[data-ann-cancel]')) { A().editAnn = null; C.renderGrid(); return; }
  const end = t.closest('[data-ann-end]');
  if (end) {
    const a = A().data.announce.find(x => x.id === +end.dataset.annEnd);
    await act(() => adminCall('announcement/save', { ...a, slug: a.project || '', ends_local: localNow(), starts_local: a.starts_local, discord: false }), 'Annonce terminée', 'announce');
    C.refreshNews(); return;
  }
  const del = t.closest('[data-ann-del]');
  if (del) { if (confirm('Supprimer cette annonce ?')) { await act(() => adminCall('announcement/delete', { id: +del.dataset.annDel }), 'Annonce supprimée', 'announce'); C.refreshNews(); } return; }
  const cd = t.closest('[data-code-del]');
  if (cd) { if (confirm('Supprimer ce code ? Il ne pourra plus être utilisé.')) await act(() => adminCall('code/delete', { code: cd.dataset.codeDel }), 'Code supprimé', 'codes'); return; }
  const sd = t.closest('[data-stats-days]');
  if (sd) { A().statsDays = +sd.dataset.statsDays; A().data.stats = null; C.renderGrid(); load('stats', true); return; }
  const bm = t.closest('[data-beta-mode]');
  if (bm) { await act(() => adminCall('beta-mode', { slug: A().testersSlug, mode: bm.dataset.betaMode }), bm.dataset.betaMode === 'testers' ? 'Bêta réservée aux testeurs' : 'Bêta ouverte à tous', 'testers'); C.refreshCatalog({ silent: true }); return; }
  const td = t.closest('[data-tester-del]');
  if (td) { await act(() => adminCall('tester/remove', { slug: A().testersSlug, user_id: +td.dataset.testerDel }), 'Testeur retiré', 'testers'); return; }
  if (t.closest('[data-discord-test]')) { await act(() => adminCall('discord', { test: true }), 'Message envoyé sur Discord'); return; }
  if (t.closest('[data-discord-off]')) { if (confirm('Ne plus rien publier sur Discord ?')) await act(() => adminCall('discord', { webhook: '' }), 'Discord désactivé', 'discord'); return; }
}

function formData(f) {
  const o = {};
  for (const el of f.elements) {
    if (!el.name || el.disabled) continue;
    o[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  }
  return o;
}

async function onSubmit(e) {
  const f = e.target;
  const id = f.id;
  const maint = f.dataset?.maint;
  if (!['annForm', 'codeForm', 'testerForm', 'ghCreateForm', 'discordForm'].includes(id) && !maint) return;
  e.preventDefault();
  const d = formData(f);
  const btn = f.querySelector('button:not([type=button])');
  if (btn) btn.disabled = true;
  try {
    if (id === 'annForm') {
      if (d.id === '') delete d.id;
      if (await act(() => adminCall('announcement/save', d), d.id ? 'Annonce modifiée' : 'Annonce publiée', 'announce')) { A().editAnn = null; C.refreshNews(); C.renderGrid(); }
    } else if (id === 'codeForm') {
      const r = await act(() => adminCall('code/save', d), r => `${r.codes.length} code(s) créé(s)`, 'codes');
      if (r) { A().madeCodes = r.codes; C.renderGrid(); }
    } else if (id === 'testerForm') {
      if (await act(() => adminCall('tester/add', { slug: A().testersSlug, user: d.user }), r => `${r.user.name} est testeur`, 'testers')) f.reset();
    } else if (id === 'ghCreateForm') {
      const r = await act(() => adminCall('github/create', d), r => `${r.name} ajouté au catalogue`);
      if (r) { A().created = r; await C.refreshCatalog({ silent: true }); C.renderGrid(); }
    } else if (id === 'discordForm') {
      if (!d.webhook.trim()) { C.toast('Colle l\'adresse du webhook', 'err'); return; }
      if (await act(() => adminCall('discord', { webhook: d.webhook.trim(), test: true }), 'Webhook enregistré : message de test envoyé', 'discord')) f.reset();
    } else if (maint) {
      await act(() => adminCall('project/maintenance', { slug: maint, on: d.on, message: d.message }), d.on ? 'Maintenance activée' : 'Maintenance terminée', 'maint');
      C.refreshCatalog({ silent: true }); C.refreshNews();
    }
  } finally { if (btn) btn.disabled = false; }
}

function onChange(e) {
  const t = e.target;
  if (t.id === 'testersProject') { A().testersSlug = t.value || null; A().data.testers = null; C.renderGrid(); if (t.value) load('testers', true); return; }
  if (t.name === 'kind' && t.closest('#codeForm')) {
    const rel = t.value === 'release';
    t.form.querySelector('.k-coins').classList.toggle('hidden', rel);
    t.form.querySelector('.k-release').classList.toggle('hidden', !rel);
    if (rel && !(A().data.releases || []).length) C.toast('Aucune version publiée à débloquer', 'err');
  }
}
