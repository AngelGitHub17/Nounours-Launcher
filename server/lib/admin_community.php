<?php
/**
 * NounoursLauncher — administration des fonctions « communauté » (v5)
 * Annonces, maintenance, codes cadeaux, testeurs, statistiques, création depuis GitHub, Discord.
 */
declare(strict_types=1);

function nl_admin_community_routes(): array
{
    return [
        'admin/announcements'       => 'admin_announcements',
        'admin/announcement/save'   => 'admin_announcement_save',
        'admin/announcement/delete' => 'admin_announcement_delete',
        'admin/project/maintenance' => 'admin_project_maintenance',
        'admin/codes'               => 'admin_codes',
        'admin/code/save'           => 'admin_code_save',
        'admin/code/delete'         => 'admin_code_delete',
        'admin/testers'             => 'admin_testers',
        'admin/tester/add'          => 'admin_tester_add',
        'admin/tester/remove'       => 'admin_tester_remove',
        'admin/beta-mode'           => 'admin_beta_mode',
        'admin/stats'               => 'admin_stats',
        'admin/github/create'       => 'admin_github_create',
        'admin/discord'             => 'admin_discord',
    ];
}

function nl_project_by_ref(array $in): array
{
    $st = isset($in['project_id']) && (int)$in['project_id'] > 0
        ? nl_db()->prepare('SELECT * FROM nl_projects WHERE id = ?')
        : nl_db()->prepare('SELECT * FROM nl_projects WHERE slug = ?');
    $st->execute([isset($in['project_id']) && (int)$in['project_id'] > 0 ? (int)$in['project_id'] : (string)($in['slug'] ?? '')]);
    return $st->fetch() ?: nl_fail('Projet introuvable', 404);
}

// ---------- Annonces ----------

function admin_announcements(): never
{
    $rows = nl_db()->query('SELECT a.*, p.slug, p.name AS project_name FROM nl_announcements a LEFT JOIN nl_projects p ON p.id = a.project_id ORDER BY a.id DESC LIMIT 100')->fetchAll();
    nl_json(['announcements' => array_map(fn($a) => nl_fmt_announcement($a) + [
        'discord' => (bool)$a['discord'], 'posted' => (bool)$a['posted'],
        'starts_local' => nl_utc_to_paris_input($a['starts_at']), 'ends_local' => nl_utc_to_paris_input($a['ends_at']),
        'active' => (!$a['starts_at'] || strtotime($a['starts_at'] . ' UTC') <= time()) && (!$a['ends_at'] || strtotime($a['ends_at'] . ' UTC') > time()),
    ], $rows)]);
}

/** Date saisie à l'heure de Paris → UTC (passée acceptée, contrairement aux sorties programmées) */
function nl_paris_any_to_utc(?string $local): ?string
{
    $local = trim((string)$local);
    if ($local === '') { return null; }
    try { $d = new DateTime($local, new DateTimeZone('Europe/Paris')); } catch (Throwable) { nl_fail('Date invalide'); }
    $d->setTimezone(new DateTimeZone('UTC'));
    return $d->format('Y-m-d H:i:s');
}

function admin_announcement_save(): never
{
    $in = nl_input();
    $id = (int)($in['id'] ?? 0);
    $pid = null;
    if (!empty($in['slug']) || !empty($in['project_id'])) { $pid = (int)nl_project_by_ref($in)['id']; }
    $d = [
        nl_str($in, 'title', 120, true), nl_str($in, 'body', 4000),
        nl_enum($in, 'level', ['info', 'success', 'warning', 'maintenance'], 'info'),
        $pid, nl_bool($in, 'banner'),
        nl_paris_any_to_utc($in['starts_local'] ?? null), nl_paris_any_to_utc($in['ends_local'] ?? null),
        nl_bool($in, 'discord'),
    ];
    if ($d[5] && $d[6] && $d[6] <= $d[5]) { nl_fail('La fin doit être après le début'); }
    $db = nl_db();
    if ($id) {
        $db->prepare('UPDATE nl_announcements SET title=?, body=?, level=?, project_id=?, banner=?, starts_at=?, ends_at=?, discord=? WHERE id=?')->execute([...$d, $id]);
    } else {
        $db->prepare('INSERT INTO nl_announcements (title, body, level, project_id, banner, starts_at, ends_at, discord) VALUES (?,?,?,?,?,?,?,?)')->execute($d);
        $id = (int)$db->lastInsertId();
    }
    nl_discord_tick();
    nl_json(['ok' => true, 'id' => $id]);
}

function admin_announcement_delete(): never
{
    nl_db()->prepare('DELETE FROM nl_announcements WHERE id = ?')->execute([(int)(nl_input()['id'] ?? 0)]);
    nl_json(['ok' => true]);
}

/** Mode maintenance d'un projet : {slug|project_id, on, message} */
function admin_project_maintenance(): never
{
    $in = nl_input();
    $p = nl_project_by_ref($in);
    $on = nl_bool($in, 'on');
    nl_db()->prepare('UPDATE nl_projects SET maintenance = ?, maintenance_msg = ? WHERE id = ?')
           ->execute([$on, $on ? nl_str($in, 'message', 255) : null, (int)$p['id']]);
    nl_json(['ok' => true, 'on' => (bool)$on]);
}

// ---------- Codes cadeaux ----------

function admin_codes(): never
{
    $rows = nl_db()->query('SELECT c.*, r.version, r.label, p.name AS project_name, p.slug,
                              (SELECT GROUP_CONCAT(u.display_name ORDER BY cu.created_at DESC SEPARATOR ", ") FROM nl_code_uses cu LEFT JOIN users u ON u.id = cu.user_id WHERE cu.code = c.code) AS used_by
                            FROM nl_codes c LEFT JOIN nl_releases r ON r.id = c.release_id LEFT JOIN nl_projects p ON p.id = r.project_id
                            ORDER BY c.created_at DESC LIMIT 200')->fetchAll();
    nl_json(['codes' => array_map(fn($c) => [
        'code' => nl_fmt_code($c['code']), 'raw' => $c['code'], 'kind' => $c['kind'], 'coins' => (int)$c['coins'],
        'release_id' => $c['release_id'] !== null ? (int)$c['release_id'] : null,
        'release' => $c['release_id'] ? $c['project_name'] . ' ' . ($c['label'] ?: 'v' . $c['version']) : null,
        'max_uses' => (int)$c['max_uses'], 'uses' => (int)$c['uses'], 'note' => $c['note'],
        'expires_at' => $c['expires_at'] ? gmdate('c', strtotime($c['expires_at'] . ' UTC')) : null,
        'used_by' => (string)$c['used_by'],
        'created_at' => gmdate('c', strtotime($c['created_at'] . ' UTC')),
    ], $rows)]);
}

/** Crée un ou plusieurs codes : {kind, coins | release_id, max_uses, expires_local, note, count, code?} */
function admin_code_save(): never
{
    $in = nl_input();
    $kind = nl_enum($in, 'kind', ['coins', 'release'], 'coins');
    $coins = $kind === 'coins' ? max(1, min(1_000_000, (int)($in['coins'] ?? 0))) : 0;
    $rid = null;
    if ($kind === 'release') {
        $rid = (int)($in['release_id'] ?? 0);
        $st = nl_db()->prepare('SELECT id FROM nl_releases WHERE id = ?');
        $st->execute([$rid]);
        if (!$st->fetchColumn()) { nl_fail('Choisis la version à débloquer'); }
    }
    $max = max(0, min(100000, (int)($in['max_uses'] ?? 1)));
    $exp = nl_paris_any_to_utc($in['expires_local'] ?? null);
    $note = nl_str($in, 'note', 120);
    $count = max(1, min(100, (int)($in['count'] ?? 1)));
    $custom = nl_norm_code((string)($in['code'] ?? ''));
    if ($custom !== '' && (strlen($custom) < 4 || strlen($custom) > 24)) { nl_fail('Un code personnalisé fait de 4 à 24 lettres ou chiffres'); }
    if ($custom !== '') { $count = 1; }
    $made = [];
    $ins = nl_db()->prepare('INSERT INTO nl_codes (code, kind, coins, release_id, max_uses, expires_at, note) VALUES (?,?,?,?,?,?,?)');
    for ($i = 0; $i < $count; $i++) {
        $code = $custom !== '' ? $custom : nl_new_code();
        try { $ins->execute([$code, $kind, $coins, $rid, $max, $exp, $note]); }
        catch (PDOException $e) {
            if ($custom !== '') { nl_fail('Ce code existe déjà'); }
            $i--; continue; // collision improbable : on retire
        }
        $made[] = nl_fmt_code($code);
    }
    nl_json(['ok' => true, 'codes' => $made]);
}

function admin_code_delete(): never
{
    $code = nl_norm_code((string)(nl_input()['code'] ?? ''));
    nl_db()->prepare('DELETE FROM nl_codes WHERE code = ?')->execute([$code]);
    nl_db()->prepare('DELETE FROM nl_code_uses WHERE code = ?')->execute([$code]);
    nl_json(['ok' => true]);
}

// ---------- Testeurs (bêta réservée) ----------

function admin_testers(): never
{
    $p = nl_project_by_ref(nl_input());
    $st = nl_db()->prepare('SELECT u.id, u.username, u.display_name, t.created_at FROM nl_testers t JOIN users u ON u.id = t.user_id WHERE t.project_id = ? ORDER BY u.display_name');
    $st->execute([(int)$p['id']]);
    nl_json(['beta_mode' => $p['beta_mode'] ?? 'public', 'testers' => array_map(fn($u) => [
        'id' => (int)$u['id'], 'username' => $u['username'], 'name' => $u['display_name'] ?: $u['username'],
    ], $st->fetchAll())]);
}

/** Ajoute un testeur : {slug|project_id, user} — pseudo, e-mail ou numéro de compte NounoursAccount */
function admin_tester_add(): never
{
    $in = nl_input();
    $p = nl_project_by_ref($in);
    $q = trim((string)($in['user'] ?? ''));
    if ($q === '') { nl_fail('Indique le pseudo ou l\'e-mail du compte'); }
    $st = nl_db()->prepare('SELECT id, username, display_name FROM users WHERE id = ? OR username = ? OR email = ? OR display_name = ? LIMIT 2');
    $st->execute([ctype_digit($q) ? (int)$q : 0, $q, $q, $q]);
    $found = $st->fetchAll();
    if (!$found) { nl_fail("Aucun compte NounoursAccount « $q »", 404); }
    if (count($found) > 1) { nl_fail('Plusieurs comptes correspondent : précise le pseudo exact'); }
    nl_db()->prepare('INSERT IGNORE INTO nl_testers (project_id, user_id) VALUES (?, ?)')->execute([(int)$p['id'], (int)$found[0]['id']]);
    nl_json(['ok' => true, 'user' => ['id' => (int)$found[0]['id'], 'name' => $found[0]['display_name'] ?: $found[0]['username']]]);
}

function admin_tester_remove(): never
{
    $in = nl_input();
    $p = nl_project_by_ref($in);
    nl_db()->prepare('DELETE FROM nl_testers WHERE project_id = ? AND user_id = ?')->execute([(int)$p['id'], (int)($in['user_id'] ?? 0)]);
    nl_json(['ok' => true]);
}

function admin_beta_mode(): never
{
    $in = nl_input();
    $p = nl_project_by_ref($in);
    nl_db()->prepare('UPDATE nl_projects SET beta_mode = ? WHERE id = ?')->execute([nl_enum($in, 'mode', ['public', 'testers']), (int)$p['id']]);
    nl_json(['ok' => true]);
}

// ---------- Statistiques ----------

function admin_stats(): never
{
    $in = nl_input();
    $days = max(1, min(365, (int)($in['days'] ?? 30)));
    $db = nl_db();
    $since = gmdate('Y-m-d H:i:s', time() - $days * 86400);

    // Par projet et par type d'événement
    $st = $db->prepare('SELECT p.slug, p.name, e.event, COUNT(*) n, COUNT(DISTINCT e.device) d
                        FROM nl_events e JOIN nl_projects p ON p.id = e.project_id
                        WHERE e.created_at >= ? GROUP BY p.id, e.event');
    $st->execute([$since]);
    $projects = [];
    foreach ($st->fetchAll() as $r) {
        $projects[$r['slug']] ??= ['slug' => $r['slug'], 'name' => $r['name'], 'install' => 0, 'update' => 0, 'launch' => 0, 'download' => 0, 'remove' => 0, 'unlock' => 0, 'devices' => 0];
        $projects[$r['slug']][$r['event']] = (int)$r['n'];
        if ($r['event'] === 'launch') { $projects[$r['slug']]['devices'] = (int)$r['d']; }
    }
    // Pièces dépensées par projet
    $st = $db->prepare('SELECT p.slug, p.name, SUM(pu.coins) coins, COUNT(*) n FROM nl_purchases pu JOIN nl_releases r ON r.id = pu.release_id JOIN nl_projects p ON p.id = r.project_id WHERE pu.created_at >= ? GROUP BY p.id');
    $st->execute([$since]);
    foreach ($st->fetchAll() as $r) {
        $projects[$r['slug']] ??= ['slug' => $r['slug'], 'name' => $r['name'], 'install' => 0, 'update' => 0, 'launch' => 0, 'download' => 0, 'remove' => 0, 'unlock' => 0, 'devices' => 0];
        $projects[$r['slug']]['unlock'] = (int)$r['n'];
        $projects[$r['slug']]['coins'] = (int)$r['coins'];
    }
    $projects = array_values($projects);
    usort($projects, fn($a, $b) => ($b['install'] + $b['update'] + $b['download'] + $b['launch']) <=> ($a['install'] + $a['update'] + $a['download'] + $a['launch']));

    // Courbe par jour (installations + mises à jour + téléchargements, et lancements)
    $st = $db->prepare("SELECT DATE(created_at) day, SUM(event IN ('install','update','download')) dl, SUM(event = 'launch') launch FROM nl_events WHERE created_at >= ? GROUP BY day ORDER BY day");
    $st->execute([$since]);
    $byDay = [];
    foreach ($st->fetchAll() as $r) { $byDay[$r['day']] = ['dl' => (int)$r['dl'], 'launch' => (int)$r['launch']]; }
    $series = [];
    for ($t = strtotime(gmdate('Y-m-d', time() - ($days - 1) * 86400)); $t <= time(); $t += 86400) {
        $k = gmdate('Y-m-d', $t);
        $series[] = ['day' => $k] + ($byDay[$k] ?? ['dl' => 0, 'launch' => 0]);
    }
    // Systèmes
    $st = $db->prepare('SELECT platform, COUNT(DISTINCT device) d, COUNT(*) n FROM nl_events WHERE created_at >= ? AND platform IS NOT NULL GROUP BY platform ORDER BY n DESC');
    $st->execute([$since]);
    $platforms = array_map(fn($r) => ['platform' => $r['platform'], 'events' => (int)$r['n'], 'devices' => (int)$r['d']], $st->fetchAll());
    // Versions installées (dernière installation/mise à jour connue de chaque appareil)
    $versions = $db->query("SELECT p.slug, p.name, e.version, COUNT(*) n FROM (
                                SELECT project_id, device, MAX(id) last FROM nl_events WHERE event IN ('install','update') AND device IS NOT NULL GROUP BY project_id, device
                            ) x JOIN nl_events e ON e.id = x.last JOIN nl_projects p ON p.id = e.project_id
                            GROUP BY p.id, e.version ORDER BY p.name, n DESC")->fetchAll();
    $byProj = [];
    foreach ($versions as $v) { $byProj[$v['slug']]['name'] = $v['name']; $byProj[$v['slug']]['versions'][] = ['version' => $v['version'], 'devices' => (int)$v['n']]; }
    // Totaux
    $st = $db->prepare("SELECT COUNT(DISTINCT device) FROM nl_events WHERE created_at >= ? AND device IS NOT NULL");
    $st->execute([gmdate('Y-m-d H:i:s', time() - 7 * 86400)]);
    $active7 = (int)$st->fetchColumn();
    $st = $db->prepare('SELECT COALESCE(SUM(coins), 0) FROM nl_purchases WHERE created_at >= ?');
    $st->execute([$since]);
    $coins = (int)$st->fetchColumn();
    $st = $db->prepare('SELECT COUNT(*) FROM nl_code_uses WHERE created_at >= ?');
    $st->execute([$since]);
    $codes = (int)$st->fetchColumn();

    nl_json([
        'days' => $days,
        'totals' => [
            'active_devices_7d' => $active7,
            'installs' => array_sum(array_column($projects, 'install')),
            'updates' => array_sum(array_column($projects, 'update')),
            'downloads_web' => array_sum(array_column($projects, 'download')),
            'launches' => array_sum(array_column($projects, 'launch')),
            'coins_spent' => $coins,
            'codes_used' => $codes,
        ],
        'projects' => $projects,
        'series' => $series,
        'platforms' => $platforms,
        'installed_versions' => $byProj,
    ]);
}

// ---------- Créer un projet depuis un dépôt GitHub ----------

/** {repo: "owner/nom" ou adresse GitHub, type?, visibility?} → fiche remplie + versions importées */
function admin_github_create(): never
{
    $in = nl_input();
    $repo = nl_gh_repo_from_url((string)($in['repo'] ?? '')) ?? (preg_match('#^[\w.-]+/[\w.-]+$#', trim((string)($in['repo'] ?? ''))) ? trim((string)$in['repo']) : null);
    if (!$repo) { nl_fail('Colle l\'adresse du dépôt GitHub (ex. AngelGitHub17/RzParty)'); }
    [$code, $g] = nl_gh_request("/repos/$repo");
    if ($code !== 200 || !is_array($g)) {
        nl_fail($code === 404 ? "Dépôt introuvable ou privé sans accès : $repo (ajoute-le au jeton GitHub du serveur)" : "GitHub ne répond pas (code $code)", 400);
    }
    $db = nl_db();
    $slug = nl_slugify((string)($in['slug'] ?? $g['name']));
    $st = $db->prepare('SELECT id FROM nl_projects WHERE slug = ? OR github_repo = ?');
    $st->execute([$slug, $g['full_name']]);
    if ($st->fetchColumn()) { nl_fail("Un projet « $slug » ou relié à ce dépôt existe déjà"); }
    $name = trim(preg_replace('/(?<=[a-z])(?=[A-Z])|[-_]+/', ' ', (string)$g['name']) ?? $g['name']);
    $name = str_contains((string)$g['name'], '-') || str_contains((string)$g['name'], '_') ? str_replace(' ', '', ucwords($name)) : $g['name'];
    $type = in_array($in['type'] ?? '', NL_TYPES, true) ? $in['type'] : nl_guess_type($g);
    $db->prepare("INSERT INTO nl_projects (slug, name, type, short_desc, description, accent_color, website_url, repo_url, github_repo, status, visibility, tags, sort_order)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', ?, ?, 100)")
       ->execute([
           $slug, $name, $type, mb_substr((string)($g['description'] ?? ''), 0, 200) ?: $name, (string)($g['description'] ?? ''),
           '#f07c00', ($g['homepage'] ?? '') ?: null, $g['html_url'], $g['full_name'],
           in_array($in['visibility'] ?? '', ['public', 'members', 'private'], true) ? $in['visibility'] : 'public',
           implode(',', array_slice((array)($g['topics'] ?? []), 0, 8)),
       ]);
    $id = (int)$db->lastInsertId();
    $report = [];
    try { $report = nl_gh_import($id, 15); } catch (Throwable $e) { $report = ['error' => $e->getMessage()]; }
    nl_json(['ok' => true, 'id' => $id, 'slug' => $slug, 'name' => $name, 'type' => $type, 'private' => (bool)$g['private'], 'import' => $report]);
}

function nl_guess_type(array $g): string
{
    $t = strtolower(implode(' ', [(string)$g['name'], (string)($g['description'] ?? ''), implode(' ', (array)($g['topics'] ?? [])), (string)($g['language'] ?? '')]));
    return match (true) {
        (bool)preg_match('/minecraft|paper|spigot|bukkit|plugin/', $t) => 'plugin',
        (bool)preg_match('/resource ?pack|texture/', $t)               => 'pack',
        (bool)preg_match('/\bbot\b|discord/', $t)                      => 'bot',
        in_array(strtolower((string)($g['language'] ?? '')), ['php', 'html', 'css', 'vue', 'astro'], true) => 'site',
        default                                                        => 'app',
    };
}

// ---------- Discord ----------

/** {webhook?: adresse (vide = retirer), test?: true} */
function admin_discord(): never
{
    $in = nl_input();
    if (array_key_exists('webhook', $in)) {
        $w = trim((string)$in['webhook']);
        if ($w !== '' && !preg_match('#^https://(discord|discordapp)\.com/api/webhooks/\d+/[\w-]+$#', $w)) { nl_fail('Adresse de webhook Discord invalide'); }
        nl_setting_set('discord_webhook', $w === '' ? null : $w);
    }
    $ok = null;
    if (!empty($in['test'])) {
        $ok = nl_discord_post(['content' => '✅ NounoursLauncher est relié à ce salon : les nouvelles versions et les annonces arriveront ici.']);
        if (!$ok) { nl_fail('Discord a refusé le message : vérifie l\'adresse du webhook'); }
    }
    nl_json(['ok' => true, 'configured' => nl_discord_webhook() !== '', 'tested' => $ok]);
}
