<?php
/**
 * NounoursAccount — préférences synchronisées entre appareils (NounoursOS, launcher…)
 *   GET  ?r=prefs/get&app=nounoursos         → {data, version, updated_at, by}
 *   POST ?r=prefs/put {app, data, base_version, by}
 *        → {version} ; 409 {error, version} si quelqu'un a écrit entre-temps (le client fusionne puis réessaie)
 * Connexion requise (Authorization: Bearer <jeton>). Un document JSON par compte et par application, 64 Kio max.
 * Ne jamais y mettre de secret : le client n'envoie que des réglages d'apparence et de confort.
 */
declare(strict_types=1);

const NL_PREFS_MAX = 65536;

function nl_prefs_schema(): void
{
    $flag = dirname(__DIR__) . '/cache/.prefs_v1';
    if (is_file($flag)) { return; }
    nl_db()->exec("CREATE TABLE IF NOT EXISTS nl_prefs (
      user_id     INT NOT NULL,
      app         VARCHAR(32) NOT NULL,
      data        MEDIUMTEXT NOT NULL,
      version     INT UNSIGNED NOT NULL DEFAULT 1,
      updated_by  VARCHAR(80) NULL,
      updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, app)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    if (!is_dir(dirname($flag))) { @mkdir(dirname($flag), 0755, true); }
    @file_put_contents($flag, gmdate('c'));
}

/** Appareils seulement (jeton du launcher / de NounoursOS) : pas de cookie de session, donc pas de CSRF */
function nl_prefs_user(): array
{
    $u = nl_bearer() !== null ? nl_user() : null;
    if (!$u) { nl_fail('Connexion requise', 401); }
    return $u;
}

function nl_prefs_app(?string $app): string
{
    $app = (string)$app;
    if (!preg_match('/^[a-z0-9_-]{2,32}$/', $app)) { nl_fail('Application invalide'); }
    return $app;
}

function route_prefs_get(): never
{
    $u = nl_prefs_user();
    $app = nl_prefs_app($_GET['app'] ?? null);
    nl_prefs_schema();
    $st = nl_db()->prepare('SELECT data, version, updated_by, updated_at FROM nl_prefs WHERE user_id = ? AND app = ?');
    $st->execute([(int)$u['id'], $app]);
    $r = $st->fetch();
    nl_json($r ? ['data' => json_decode($r['data'], true), 'version' => (int)$r['version'], 'by' => $r['updated_by'],
                  'updated_at' => gmdate('c', strtotime($r['updated_at'] . ' UTC'))]
               : ['data' => null, 'version' => 0, 'by' => null, 'updated_at' => null],
            200, ['Cache-Control' => 'no-store']);
}

function route_prefs_put(): never
{
    nl_require_post();
    $u = nl_prefs_user();
    $in = nl_input();
    $app = nl_prefs_app($in['app'] ?? null);
    if (!isset($in['data']) || !is_array($in['data'])) { nl_fail('Données manquantes'); }
    $json = json_encode($in['data'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($json === false || strlen($json) > NL_PREFS_MAX) { nl_fail('Préférences trop volumineuses (64 Kio max)', 413); }
    $base = (int)($in['base_version'] ?? 0);
    $by = mb_substr(trim((string)($in['by'] ?? '')), 0, 80) ?: null;
    nl_prefs_schema();
    $db = nl_db();
    $uid = (int)$u['id'];
    $db->beginTransaction();
    $st = $db->prepare('SELECT version FROM nl_prefs WHERE user_id = ? AND app = ? FOR UPDATE');
    $st->execute([$uid, $app]);
    $actuelle = $st->fetchColumn();
    $actuelle = $actuelle === false ? 0 : (int)$actuelle;
    if ($actuelle !== $base) {
        $db->rollBack();
        nl_json(['error' => 'Modifié depuis un autre appareil', 'version' => $actuelle], 409);
    }
    if ($actuelle === 0) {
        $db->prepare('INSERT INTO nl_prefs (user_id, app, data, version, updated_by) VALUES (?, ?, ?, 1, ?)')
           ->execute([$uid, $app, $json, $by]);
    } else {
        $db->prepare('UPDATE nl_prefs SET data = ?, version = version + 1, updated_by = ? WHERE user_id = ? AND app = ?')
           ->execute([$json, $by, $uid, $app]);
    }
    $db->commit();
    nl_json(['version' => $actuelle + 1]);
}
