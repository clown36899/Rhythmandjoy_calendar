<?php
// PHP 5.4 on Cafe24. Neither the invitation key nor the database is in the web root.
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store, private');
header('X-Content-Type-Options: nosniff');

function reply($code, $data) {
    http_response_code($code);
    echo json_encode($data);
    exit;
}

$dir = dirname(__DIR__) . '/line5-private';
$hash = @file_get_contents($dir . '/access.sha256');
if (!$hash) reply(503, array('error'=>'unavailable'));
$key = isset($_SERVER['HTTP_X_RENT_KEY']) ? $_SERVER['HTTP_X_RENT_KEY'] : '';
if (!preg_match('/^[a-f0-9]{32}$/D', $key) || hash('sha256', $key) !== trim($hash)) {
    reply(403, array('error'=>'access'));
}
$method = $_SERVER['REQUEST_METHOD'];
if ($method !== 'GET' && $method !== 'POST') reply(405, array('error'=>'method'));
if ($method === 'POST') {
    $type = isset($_SERVER['CONTENT_TYPE']) ? $_SERVER['CONTENT_TYPE'] :
        (isset($_SERVER['HTTP_CONTENT_TYPE']) ? $_SERVER['HTTP_CONTENT_TYPE'] : '');
    if (strtolower(trim(strtok($type, ';'))) !== 'application/json') {
        reply(415, array('error'=>'json'));
    }
    $input = json_decode(file_get_contents('php://input', false, null, 0, 1024), true);
    if (!isset($input['home'], $input['who'], $input['score'], $input['version']) ||
        !is_string($input['home']) || !in_array($input['who'], array('joy', 'seulgi'), true) ||
        !is_int($input['score']) || $input['score'] < 0 || $input['score'] > 5 ||
        !is_int($input['version']) || $input['version'] < 0) reply(400, array('error'=>'invalid'));

    // Accept only real posts in the current release. An index or a page number is never an identity.
    $html = file_get_contents(__DIR__ . '/line5_rent.html');
    $tag = '<script type="application/json" id="data">';
    $start = strpos($html, $tag);
    if ($start === false) reply(503, array('error'=>'catalog'));
    $start += strlen($tag);
    $data = json_decode(substr($html, $start, strpos($html, '</script>', $start) - $start), true);
    if (!isset($data['rows'])) reply(503, array('error'=>'catalog'));
    $valid = false;
    foreach ($data['rows'] as $row) {
        if ($input['home'] === $row['src'].'-'.$row['id']) { $valid = true; break; }
    }
    if (!$valid) reply(404, array('error'=>'unknown'));
}

try {
    umask(0077);
    $db = new PDO('sqlite:' . $dir . '/ratings.sqlite', null, null,
        array(PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT=>4));
    $db->exec("CREATE TABLE IF NOT EXISTS ratings (
        home TEXT NOT NULL, who TEXT NOT NULL CHECK(who IN ('joy','seulgi')),
        score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 5), version INTEGER NOT NULL,
        changed_at TEXT NOT NULL, PRIMARY KEY(home,who))");
    if ($method === 'POST') {
        // Atomic compare-and-set keeps a stale tab from silently overwriting the other device.
        $args = array($input['score'], $input['home'], $input['who']);
        if ($input['version'] === 0) {
            $q = $db->prepare("INSERT OR IGNORE INTO ratings(score,home,who,version,changed_at)
                               VALUES(?,?,?,1,datetime('now'))");
        } else {
            $q = $db->prepare("UPDATE ratings SET score=?,version=version+1,changed_at=datetime('now')
                               WHERE home=? AND who=? AND version=?");
            $args[] = $input['version'];
        }
        $q->execute($args);
        if ($q->rowCount() !== 1) reply(409, array('error'=>'conflict'));
        reply(200, array('score'=>$input['score'], 'version'=>$input['version']+1));
    }
    $out = array();
    foreach ($db->query('SELECT home,who,score,version FROM ratings') as $r) {
        $out[$r['home']][$r['who']] = array('score'=>(int)$r['score'], 'version'=>(int)$r['version']);
    }
    reply(200, array('ratings'=>(object)$out));
} catch (Exception $error) {
    reply(503, array('error'=>'unavailable'));
}
