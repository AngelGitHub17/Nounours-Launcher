<?php
/**
 * NounoursLauncher — fonctions « communauté » (v5)
 *  - Quoi de neuf : annonces, versions récentes, sorties à venir (?r=news)
 *  - Maintenance par projet
 *  - Historique des pièces et déblocages du compte (?r=me/coins)
 *  - Codes cadeaux (?r=redeem)
 *  - Bêta réservée aux testeurs
 *  - Statistiques anonymes (?r=stats/event)
 *  - Annonces Discord (webhook)
 */
declare(strict_types=1);

// ---------- Bêta réservée aux testeurs ----------

/** Le compte connecté est-il testeur de ce projet ? (les admins le sont toujours) */
function nl_is_tester(int $projectId): bool
{
    static $cache = [];
    $u = nl_user();
    if (!$u) { return false; }
    if ($u['role'] >= 2) { return true; }
    if (!array_key_exists($u['id'], $cache)) {
        try {
            $st = nl_db()->prepare('SELECT project_id FROM nl_testers WHERE user_id = ?');
            $st->execute([$u['id']]);
            $cache[$u['id']] = array_map('intval', array_column($st->fetchAll(), 'project_id'));
        } catch (Throwable) { $cache[$u['id']] = []; }
    }
    return in_array($projectId, $cache[$u['id']], true);
}

/**
 * Canal réellement servi pour ce projet :
 *  - bêta publique : celui demandé par le launcher ;
 *  - bêta réservée : les testeurs reçoivent la bêta (même en canal stable), les autres le stable.
 */
function nl_effective_channel(array $p, string $channel): string
{
    if (($p['beta_mode'] ?? 'public') !== 'testers') { return $channel; }
    return nl_is_tester((int)$p['id']) ? 'beta' : 'stable';
}

// ---------- Quoi de neuf ----------

function nl_active_announcements(int $level): array
{
    $vis = nl_visibilities_for($level);
    $rows = nl_db()->query("SELECT a.*, p.slug, p.name AS project_name, p.visibility
                            FROM nl_announcements a LEFT JOIN nl_projects p ON p.id = a.project_id
                            WHERE (a.starts_at IS NULL OR a.starts_at <= UTC_TIMESTAMP())
                              AND (a.ends_at IS NULL OR a.ends_at > UTC_TIMESTAMP())
                            ORDER BY a.banner DESC, COALESCE(a.starts_at, a.created_at) DESC LIMIT 30")->fetchAll();
    $out = [];
    foreach ($rows as $a) {
        if ($a['project_id'] !== null && !in_array($a['visibility'], $vis, true)) { continue; }
        $out[] = nl_fmt_announcement($a);
    }
    return $out;
}

function nl_fmt_announcement(array $a): array
{
    $iso = fn($d) => $d ? gmdate('c', strtotime($d . ' UTC')) : null;
    return [
        'id'       => (int)$a['id'],
        'title'    => $a['title'],
        'body'     => (string)$a['body'],
        'level'    => $a['level'],
        'banner'   => (bool)$a['banner'],
        'project'  => $a['slug'] ?? null,
        'project_name' => $a['project_name'] ?? null,
        'starts_at' => $iso($a['starts_at'] ?: $a['created_at']),
        'ends_at'  => $iso($a['ends_at']),
    ];
}

/** ?r=news : annonces, versions sorties récemment, sorties à venir */
function route_news(): never
{
    $level = nl_viewer_level();
    $platform = q_platform();
    $channel = q_channel();
    $recent = []; $upcoming = []; $maintenance = [];
    foreach (nl_load($level) as $p) {
        if ($p['type'] === 'launcher' && $p['slug'] === (nl_config()['launcher_slug'] ?? '')) { /* le launcher a ses propres notes */ }
        $ch = nl_channels_for(nl_effective_channel($p, $channel));
        $meta = ['slug' => $p['slug'], 'name' => $p['name'], 'icon' => nl_abs_url($p['icon_url']) ?? nl_default_icon($p), 'accent' => $p['accent_color'], 'type' => $p['type']];
        if ((int)($p['maintenance'] ?? 0)) { $maintenance[] = $meta + ['message' => (string)$p['maintenance_msg']]; }
        foreach ($p['releases'] as $r) {
            if (!(int)$r['published'] || !in_array($r['channel'], $ch, true)) { continue; }
            if ($platform !== null && !array_filter($r['assets'], fn($a) => in_array($a['platform'], [$platform, 'any'], true))) { continue; }
            $item = $meta + [
                'release_id' => (int)$r['id'], 'version' => $r['version'], 'label' => $r['label'] ?? null,
                'channel' => $r['channel'], 'notes' => mb_substr((string)$r['notes'], 0, 600),
                'access' => nl_release_access($r),
            ];
            if (nl_release_available($r)) {
                $date = $r['available_at'] ?: $r['pub_date'];
                if (strtotime($date . ' UTC') < time() - 60 * 86400) { continue; }
                $recent[] = $item + ['date' => gmdate('c', strtotime($date . ' UTC'))];
            } else {
                $upcoming[] = $item + ['date' => gmdate('c', strtotime($r['available_at'] . ' UTC'))];
            }
        }
    }
    usort($recent, fn($a, $b) => strcmp($b['date'], $a['date']));
    usort($upcoming, fn($a, $b) => strcmp($a['date'], $b['date']));
    nl_json([
        'announcements' => nl_active_announcements($level),
        'maintenance'   => $maintenance,
        'recent'        => array_slice($recent, 0, 25),
        'upcoming'      => array_slice($upcoming, 0, 15),
        'time'          => gmdate('c'),
    ], 200, ['Cache-Control' => 'private, no-cache']);
}

// ---------- Pièces et déblocages du compte ----------

/** Colonnes du journal de pièces de NounoursAccount (la table appartient aux sites, pas au launcher) */
function nl_coin_log_columns(): array
{
    static $cols = null;
    if ($cols !== null) { return $cols; }
    try {
        $cols = array_column(nl_db()->query('SHOW COLUMNS FROM na_coin_log')->fetchAll(), 'Field');
    } catch (Throwable) { $cols = []; }
    return $cols;
}

/** ?r=me/coins : solde, derniers mouvements, versions débloquées */
function route_me_coins(): never
{
    $u = nl_require_user();
    $cols = nl_coin_log_columns();
    $log = [];
    if (in_array('amount', $cols, true) && in_array('user_id', $cols, true)) {
        $time = null;
        foreach (['created_at', 'date', 'created', 'at', 'ts', 'timestamp'] as $c) { if (in_array($c, $cols, true)) { $time = $c; break; } }
        $sel = 'amount'
             . (in_array('reason', $cols, true) ? ', reason' : ", '' AS reason")
             . (in_array('source', $cols, true) ? ', source' : ", '' AS source")
             . ($time ? ", `$time` AS at" : ', NULL AS at');
        $order = in_array('id', $cols, true) ? 'id' : ($time ? "`$time`" : 'amount');
        $st = nl_db()->prepare("SELECT $sel FROM na_coin_log WHERE user_id = ? ORDER BY $order DESC LIMIT 60");
        $st->execute([$u['id']]);
        foreach ($st->fetchAll() as $r) {
            // Les sites écrivent ce journal à l'heure du serveur MySQL d'OVH (Paris), pas en UTC
            $at = null;
            if (is_numeric($r['at'])) { $at = (int)$r['at']; }
            elseif ($r['at']) {
                try { $at = (new DateTime((string)$r['at'], new DateTimeZone((string)(nl_config()['coin_log_tz'] ?? 'Europe/Paris'))))->getTimestamp(); } catch (Throwable) {}
            }
            $log[] = ['amount' => (int)$r['amount'], 'reason' => (string)$r['reason'], 'source' => (string)$r['source'], 'at' => $at ? gmdate('c', $at) : null];
        }
    }
    $st = nl_db()->prepare('SELECT pu.coins, pu.created_at, r.id AS release_id, r.version, r.label, p.slug, p.name
                            FROM nl_purchases pu JOIN nl_releases r ON r.id = pu.release_id JOIN nl_projects p ON p.id = r.project_id
                            WHERE pu.user_id = ? ORDER BY pu.created_at DESC');
    $st->execute([$u['id']]);
    $unlocked = array_map(fn($r) => [
        'slug' => $r['slug'], 'project' => $r['name'], 'release_id' => (int)$r['release_id'],
        'name' => $r['label'] ?: 'v' . $r['version'], 'coins' => (int)$r['coins'],
        'at' => gmdate('c', strtotime($r['created_at'] . ' UTC')),
    ], $st->fetchAll());
    nl_json(['balance' => (int)$u['balance'], 'log' => $log, 'unlocked' => $unlocked]);
}

// ---------- Codes cadeaux ----------

function nl_norm_code(string $c): string
{
    return strtoupper(preg_replace('/[^A-Za-z0-9]/', '', $c) ?? '');
}

/** Code lisible : NNRS-7KQ2 (sans 0/O/1/I pour éviter les confusions) */
function nl_new_code(): string
{
    $alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    $s = '';
    for ($i = 0; $i < 8; $i++) { $s .= $alpha[random_int(0, strlen($alpha) - 1)]; }
    return $s;
}

function nl_fmt_code(string $c): string
{
    return strlen($c) === 8 ? substr($c, 0, 4) . '-' . substr($c, 4) : $c;
}

/** ?r=redeem {code} : utilise un code cadeau avec le compte connecté */
function route_redeem(): never
{
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') { nl_fail('POST attendu', 405); }
    $u = nl_require_user();
    $code = nl_norm_code((string)(nl_input()['code'] ?? ''));
    if ($code === '') { nl_fail('Entre un code'); }
    // Anti-essais au hasard : 10 codes faux par heure et par compte
    $key = 'redeem_fail:' . $u['id'] . ':' . gmdate('YmdH');
    if ((int)(nl_setting($key) ?? 0) >= 10) { nl_fail('Trop d\'essais : réessaie dans une heure', 429); }

    $db = nl_db();
    $db->beginTransaction();
    try {
        $st = $db->prepare('SELECT * FROM nl_codes WHERE code = ? FOR UPDATE');
        $st->execute([$code]);
        $c = $st->fetch();
        $fail = null;
        if (!$c) { $fail = 'Code inconnu'; }
        elseif ($c['expires_at'] !== null && strtotime($c['expires_at'] . ' UTC') < time()) { $fail = 'Ce code a expiré'; }
        elseif ((int)$c['max_uses'] > 0 && (int)$c['uses'] >= (int)$c['max_uses']) { $fail = 'Ce code a déjà été utilisé'; }
        else {
            $chk = $db->prepare('SELECT 1 FROM nl_code_uses WHERE code = ? AND user_id = ?');
            $chk->execute([$code, $u['id']]);
            if ($chk->fetchColumn()) { $fail = 'Tu as déjà utilisé ce code'; }
        }
        if ($fail) {
            $db->rollBack();
            if ($fail === 'Code inconnu') { nl_setting_set($key, (string)((int)(nl_setting($key) ?? 0) + 1)); }
            nl_fail($fail, 400);
        }
        $db->prepare('INSERT INTO nl_code_uses (code, user_id) VALUES (?, ?)')->execute([$code, $u['id']]);
        $db->prepare('UPDATE nl_codes SET uses = uses + 1 WHERE code = ?')->execute([$code]);
        $result = ['ok' => true, 'kind' => $c['kind']];
        if ($c['kind'] === 'coins') {
            $n = (int)$c['coins'];
            $db->prepare('UPDATE users SET balance = balance + ? WHERE id = ?')->execute([$n, $u['id']]);
            try {
                $db->prepare("INSERT INTO na_coin_log (user_id, amount, reason, source) VALUES (?, ?, ?, 'launcher')")
                   ->execute([$u['id'], $n, 'Code cadeau ' . nl_fmt_code($code)]);
            } catch (Throwable) { /* journal facultatif */ }
            $result['coins'] = $n;
            $result['message'] = "+$n pièces !";
        } else {
            $r = $db->prepare('SELECT r.id, r.version, r.label, p.name, p.slug FROM nl_releases r JOIN nl_projects p ON p.id = r.project_id WHERE r.id = ?');
            $r->execute([(int)$c['release_id']]);
            $rel = $r->fetch();
            if (!$rel) { throw new RuntimeException('Version du code introuvable'); }
            $db->prepare('INSERT IGNORE INTO nl_purchases (user_id, release_id, coins) VALUES (?, ?, 0)')->execute([$u['id'], (int)$rel['id']]);
            $result['slug'] = $rel['slug'];
            $result['message'] = $rel['name'] . ' ' . ($rel['label'] ?: 'v' . $rel['version']) . ' débloquée !';
        }
        $db->commit();
        $me = nl_user_by_id($u['id']);
        $result['balance'] = (int)($me['balance'] ?? 0);
        nl_json($result);
    } catch (Throwable $e) {
        if ($db->inTransaction()) { $db->rollBack(); }
        throw $e;
    }
}

// ---------- Statistiques anonymes ----------

/** ?r=stats/event {slug, version, platform, event, device} — envoyé par le launcher, sans donnée personnelle */
function route_stats_event(): never
{
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') { nl_fail('POST attendu', 405); }
    $in = nl_input();
    $event = (string)($in['event'] ?? '');
    if (!in_array($event, ['install', 'update', 'launch', 'remove'], true)) { nl_fail('Événement inconnu'); }
    $device = preg_match('/^[a-f0-9]{16,64}$/', (string)($in['device'] ?? '')) ? substr(hash('sha256', 'nl|' . $in['device']), 0, 16) : null;
    $st = nl_db()->prepare('SELECT id FROM nl_projects WHERE slug = ?');
    $st->execute([(string)($in['slug'] ?? '')]);
    $pid = (int)($st->fetchColumn() ?: 0);
    if (!$pid) { nl_json(['ok' => false]); }
    nl_log_event($pid, $event, 'launcher', (string)($in['version'] ?? ''), (string)($in['platform'] ?? ''), $device, nl_user()['id'] ?? null);
    nl_json(['ok' => true]);
}

function nl_log_event(int $projectId, string $event, string $source, ?string $version, ?string $platform, ?string $device, ?int $userId): void
{
    try {
        $db = nl_db();
        // Un même appareil ne compte qu'une fois par projet/événement toutes les 10 minutes
        if ($device) {
            $st = $db->prepare('SELECT 1 FROM nl_events WHERE device = ? AND project_id = ? AND event = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 10 MINUTE LIMIT 1');
            $st->execute([$device, $projectId, $event]);
            if ($st->fetchColumn()) { return; }
        }
        $version = $version !== null && nl_valid_version(ltrim($version, 'vV')) ? nl_norm_version(ltrim($version, 'vV')) : null;
        $platform = in_array($platform, NL_PLATFORMS, true) ? $platform : null;
        $db->prepare('INSERT INTO nl_events (project_id, version, platform, event, source, device, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())')
           ->execute([$projectId, $version, $platform, $event, $source, $device, $userId]);
    } catch (Throwable) { /* les statistiques ne bloquent jamais rien */ }
}

// ---------- Discord ----------

function nl_discord_webhook(): string
{
    $w = (string)(nl_setting('discord_webhook') ?? (nl_config()['discord_webhook'] ?? ''));
    return preg_match('#^https://(discord|discordapp)\.com/api/webhooks/\d+/[\w-]+$#', $w) ? $w : '';
}

function nl_discord_post(array $payload): bool
{
    $hook = nl_discord_webhook();
    if ($hook === '') { return false; }
    $ch = curl_init($hook . '?wait=true');
    curl_setopt_array($ch, [
        CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 8,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
        CURLOPT_POSTFIELDS => json_encode($payload + ['username' => 'NounoursLauncher', 'avatar_url' => rtrim((string)nl_config()['base_url'], '/') . '/logo.png'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
    ]);
    curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return $code >= 200 && $code < 300;
}

function nl_hex_color(?string $c): int
{
    return preg_match('/^#?([0-9a-f]{6})$/i', (string)$c, $m) ? hexdec($m[1]) : 0xF07C00;
}

/** Annonce sur Discord les versions sorties (publiques) et les annonces cochées « Discord », pas encore postées */
function nl_discord_tick(): int
{
    $db = nl_db();
    $hook = nl_discord_webhook();
    $base = rtrim((string)nl_config()['base_url'], '/');
    $rows = $db->query("SELECT r.*, p.slug, p.name, p.icon_url, p.accent_color, p.type, p.visibility, p.discord_announce, p.website_url, p.repo_url
                        FROM nl_releases r JOIN nl_projects p ON p.id = r.project_id
                        WHERE r.announced = 0 AND r.published = 1 AND (r.available_at IS NULL OR r.available_at <= UTC_TIMESTAMP())
                        ORDER BY r.id LIMIT 5")->fetchAll();
    $n = 0;
    foreach ($rows as $r) {
        $skip = $hook === '' || $r['visibility'] !== 'public' || !(int)$r['discord_announce'] || $r['channel'] === 'beta';
        $ok = true;
        if (!$skip) {
            $name = $r['label'] ?: 'v' . $r['version'];
            $notes = trim(preg_replace('/\n{3,}/', "\n\n", (string)$r['notes']) ?? '');
            $lock = (int)$r['lock_coins'] > 0 ? "\n🔒 Se débloque avec **" . (int)$r['lock_coins'] . ' pièces** NounoursAccount.' : ((int)$r['lock_login'] ? "\n🔒 Réservée aux comptes NounoursAccount." : '');
            $ok = nl_discord_post(['embeds' => [[
                'title'       => "{$r['name']} $name est disponible !",
                'url'         => $base . '/?projet=' . rawurlencode($r['slug']),
                'description' => mb_substr($notes, 0, 900) . (mb_strlen($notes) > 900 ? '…' : '') . $lock . "\n\n📥 Dans **NounoursLauncher** : " . $base . '/',
                'color'       => nl_hex_color($r['accent_color']),
                'thumbnail'   => ['url' => nl_abs_url($r['icon_url']) ?? nl_default_icon($r)],
                'footer'      => ['text' => 'NounoursLauncher'],
                'timestamp'   => gmdate('c'),
            ]]]);
        }
        if ($ok) { $db->prepare('UPDATE nl_releases SET announced = 1 WHERE id = ?')->execute([(int)$r['id']]); $n++; }
    }
    // Annonces écrites dans le launcher / le panel
    $ann = $db->query("SELECT * FROM nl_announcements WHERE discord = 1 AND posted = 0 AND (starts_at IS NULL OR starts_at <= UTC_TIMESTAMP()) ORDER BY id LIMIT 3")->fetchAll();
    foreach ($ann as $a) {
        $ok = $hook !== '' && nl_discord_post(['embeds' => [[
            'title' => ['info' => '📢 ', 'success' => '🎉 ', 'warning' => '⚠️ ', 'maintenance' => '🛠️ '][$a['level']] . $a['title'],
            'description' => mb_substr((string)$a['body'], 0, 1500),
            'color' => ['info' => 0x2B7FD6, 'success' => 0x2FB463, 'warning' => 0xF0A81E, 'maintenance' => 0x8C6FF0][$a['level']],
            'footer' => ['text' => 'NounoursLauncher'], 'timestamp' => gmdate('c'),
        ]]]);
        if ($ok || $hook === '') { $db->prepare('UPDATE nl_announcements SET posted = 1 WHERE id = ?')->execute([(int)$a['id']]); }
    }
    return $n;
}
