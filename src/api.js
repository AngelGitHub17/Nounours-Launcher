// Accès au catalogue NounoursLauncher (API PHP sur nounourscorp.fr)
// Le catalogue est gardé en cache local : le launcher reste utilisable hors ligne.

export const DEFAULT_API = 'https://nounourscorp.fr/launcher/api.php';

const LS = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* idem */ } },
};
export { LS };

export function apiUrl() {
  return LS.get('nl.api', DEFAULT_API);
}

// ---------- Compte NounoursAccount (jeton du launcher) ----------
export const auth = {
  get token() { return LS.get('nl.token'); },
  set token(v) { if (v) LS.set('nl.token', v); else LS.del('nl.token'); },
};

async function getJson(route, params = {}, { timeout = 15000, method = 'GET', body } = {}) {
  const url = new URL(apiUrl());
  url.searchParams.set('r', route);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const headers = {};
    if (auth.token) headers.Authorization = 'Bearer ' + auth.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, { method, headers, signal: ctrl.signal, cache: 'no-store', body: body !== undefined ? JSON.stringify(body) : undefined });
    if (res.status === 401 && auth.token && route !== 'auth/logout' && !route.startsWith('admin/')) {
      // Jeton révoqué ou expiré côté serveur : on se considère déconnecté
      auth.token = null;
      window.dispatchEvent(new CustomEvent('nl-auth-lost'));
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) { const err = new Error(data.error || `Erreur ${res.status}`); err.status = res.status; err.data = data; throw err; }
    return { data, etag: res.headers.get('ETag') };
  } catch (e) {
    if (e.name === 'AbortError') { const err = new Error('Le serveur ne répond pas'); err.network = true; throw err; }
    if (e instanceof TypeError) e.network = true; // réseau coupé, DNS, CORS…
    throw e;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Catalogue complet pour cette plateforme et ce canal.
 * Renvoie { projects, offline, fetchedAt } — en cas d'échec réseau, la dernière copie connue.
 */
export async function loadCatalog(platform, channel) {
  // Une copie par compte : les liens et verrous dépendent de l'utilisateur
  const key = `nl.catalog.${platform}.${channel}.${auth.token ? auth.token.slice(-8) : 'anon'}`;
  const cached = LS.get(key);
  try {
    // L'empreinte part en paramètre (pas en If-None-Match) : le serveur répond toujours 200,
    // car les réponses 304 d'OVH perdent les en-têtes CORS et passaient pour une coupure.
    let r;
    try { r = await getJson('catalog', { platform, channel, etag: cached?.etag }); }
    catch (e) {
      if (!e.network) throw e;
      await new Promise(ok => setTimeout(ok, 2000)); // un seul nouvel essai (coupure Wi-Fi brève, serveur lent)
      r = await getJson('catalog', { platform, channel, etag: cached?.etag }, { timeout: 25000 });
    }
    if (r.data.not_modified && cached) {
      cached.fetchedAt = Date.now();
      LS.set(key, cached);
      return { projects: cached.projects, offline: false, fetchedAt: cached.fetchedAt, changed: false };
    }
    const entry = { etag: r.data.etag || r.etag, projects: r.data.projects || [], fetchedAt: Date.now() };
    LS.set(key, entry);
    return { projects: entry.projects, offline: false, fetchedAt: entry.fetchedAt, changed: entry.etag !== cached?.etag || !entry.etag };
  } catch (e) {
    if (cached) return { projects: cached.projects, offline: true, fetchedAt: cached.fetchedAt, error: e.message };
    throw e;
  }
}

export async function loadStatus() {
  try { return (await getJson('status', {}, { timeout: 15000 })).data.status || {}; }
  catch { return null; }
}

export async function loadProject(slug, platform, channel) {
  // Copie locale de chaque fiche : notes de version lisibles hors ligne
  const key = `nl.project.${slug}.${platform}.${channel}`;
  try {
    const p = (await getJson('project', { slug, platform, channel })).data.project;
    try { LS.set(key, p); } catch { /* stockage plein : tant pis pour la copie */ }
    return p;
  } catch (e) {
    const cached = LS.get(key);
    if (cached && e.network) return { ...cached, offline: true };
    throw e;
  }
}

/** Quoi de neuf (annonces, sorties récentes, à venir), avec copie hors ligne */
export async function loadNews(platform, channel) {
  const key = `nl.news.${platform}.${channel}`;
  try {
    const d = (await getJson('news', { platform, channel })).data;
    LS.set(key, { ...d, fetchedAt: Date.now() });
    return { ...d, offline: false };
  } catch (e) {
    const cached = LS.get(key);
    if (cached) return { ...cached, offline: true };
    throw e;
  }
}

export function clearCache() {
  Object.keys(localStorage).filter(k => k.startsWith('nl.catalog.')).forEach(k => LS.del(k));
}

const post = (route, body = {}) => getJson(route, {}, { method: 'POST', body }).then(r => r.data);

/** Connexion par code : { code, url, poll, expires_in } */
export const authStart = label => post('auth/start', { label });
/** { pending: true } tant que le code n'est pas validé, puis { token, user } */
export const authPoll = poll => post('auth/poll', { poll });
export async function authMe() { return (await getJson('auth/me')).data.user; }
export async function authLogout() { try { await post('auth/logout'); } catch { /* déjà invalide */ } auth.token = null; }
/** Débloque une version avec des pièces : { ok, coins } */
export const unlockRelease = id => post('unlock', { release_id: id });

/** Routes d'administration (compte admin NounoursAccount connecté au launcher) */
export const adminCall = (route, body = {}) => post('admin/' + route, body);

/** Solde, mouvements de pièces et versions débloquées du compte */
export const meCoins = () => getJson('me/coins').then(r => r.data);
/** Code cadeau : { ok, kind, message, balance } */
export const redeemCode = code => post('redeem', { code });

/** Statistiques anonymes (installation, mise à jour, lancement, retrait) — jamais bloquantes */
export function statsEvent(event, slug, version, platform) {
  let device = LS.get('nl.device');
  if (!device) {
    device = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    LS.set('nl.device', device);
  }
  if (LS.get('nl.prefs', {}).stats === false) return;
  post('stats/event', { event, slug, version, platform, device }).catch(() => {});
}
