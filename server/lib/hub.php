<?php
/**
 * NounoursLauncher — ?r=me/hub (connecté : Authorization: Bearer <jeton du launcher>)
 * Tout ce que l'accueil du launcher peut afficher d'un coup : notifications, messages privés,
 * défis de la semaine, agenda, live, joueurs NSDKPlus, reprise NounoursTV, Coins.
 * ?r=me/read (POST) : marque les notifications comme lues.
 */
declare(strict_types=1);

function route_me_hub(): never
{
    $u = nl_user();
    if (!$u) { nl_fail('Connexion requise', 401); }
    nl_na_load(); $uid = (int)$u['id'];
    $safe = function (callable $f, $def = null) { try { return $f(); } catch (Throwable $e) { return $def; } };
    require_once '/home/didikaz/shared/social.php';
    $out = ['user' => nl_public_user($u) + ['profile' => 'https://didikaria.fr/u/' . rawurlencode((string)$u['username'])]];
    $out['notifications'] = $safe(fn() => ['unread' => na_notif_unread($uid), 'items' => array_map(fn($n) => ['id' => (int)$n['id'], 'title' => $n['title'], 'body' => $n['body'], 'url' => $n['url'], 'icon' => $n['icon'], 'at' => $n['created_at'], 'read' => (bool)$n['read_at']], na_notif_list($uid, 8))], ['unread' => 0, 'items' => []]);
    $out['messages'] = $safe(function () use ($uid) { require_once '/home/didikaz/shared/dm.php'; return ['unread' => na_dm_unread($uid), 'url' => 'https://didikaria.fr/messages/']; }, ['unread' => 0]);
    $out['challenges'] = $safe(function () use ($uid) { require_once '/home/didikaz/shared/community.php'; $pr = na_challenge_progress($uid);
        return array_values(array_map(fn($c, $k) => ['title' => $c['title'], 'icon' => $c['icon'], 'goal' => $c['goal'], 'coins' => $c['coins'], 'done' => !empty($pr[$k]['done_at']), 'progress' => min((int)($pr[$k]['n'] ?? 0), (int)$c['goal'])], na_challenges_week(), array_keys(na_challenges_week()))); }, []);
    $out['agenda'] = $safe(function () { require_once '/home/didikaz/shared/community.php';
        return array_map(fn($e) => ['title' => $e['title'], 'kind' => NA_EVENT_KINDS[$e['kind']][0] ?? $e['kind'], 'start' => date('c', $e['start']), 'url' => $e['url']], array_slice(array_values(array_filter(na_agenda(time() - 1800, time() + 14 * 86400), fn($e) => $e['start'] >= time() - 1800)), 0, 5)); }, []);
    $out['live'] = $safe(function () { require_once '/home/didikaz/shared/content.php'; $l = na_live_cached(); return ['live' => !empty($l['live']), 'title' => $l['title'] ?? null, 'url' => 'https://didikaria.fr/live/']; }, ['live' => false]);
    $out['newsky'] = $safe(function () use ($uid) { require_once '/home/didikaz/shared/minecraft.php'; $on = na_mc_online(); $st = auth_db()->prepare("SELECT name, playtime_s FROM na_mc_players WHERE user_id=?"); $st->execute([$uid]); $p = $st->fetch();
        return ['online' => count($on), 'players' => array_slice(array_column($on, 'name'), 0, 10), 'me' => $p ? ['name' => $p['name'], 'hours' => round($p['playtime_s'] / 3600, 1)] : null, 'address' => 'play.nsdkplus.fr']; }, null);
    $out['ntv'] = $safe(function () use ($uid) { $st = auth_db()->prepare("SELECT t.title, t.slug, t.poster, pr.position_s, pr.duration_s FROM ntvp_progress pr JOIN ntvp_profiles p ON p.id=pr.profile_id JOIN ntvp_titles t ON t.id=pr.title_id WHERE p.user_id=? AND pr.position_s > 30 AND pr.position_s < pr.duration_s - 60 ORDER BY pr.updated_at DESC LIMIT 4"); $st->execute([$uid]);
        return array_map(fn($r) => ['title' => $r['title'], 'progress' => $r['duration_s'] ? round($r['position_s'] / $r['duration_s'], 2) : 0, 'url' => 'https://ntvbydidikaria.fr/play.php?t=' . rawurlencode($r['slug'])], $st->fetchAll()); }, []);
    nl_json($out, 200, ['Cache-Control' => 'no-store']);
}

function route_me_read(): never
{
    nl_require_post();
    $u = nl_user(); if (!$u) { nl_fail('Connexion requise', 401); }
    require_once '/home/didikaz/shared/social.php';
    auth_db()->prepare("UPDATE na_notifications SET read_at=NOW() WHERE user_id=? AND read_at IS NULL")->execute([(int)$u['id']]);
    nl_json(['ok' => true]);
}
