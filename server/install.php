<?php
// Plus utilisé : le panel passe par NounoursAccount et les tables se créent seules.
// Ce fichier peut être supprimé.
http_response_code(410);
header('Content-Type: text/plain; charset=utf-8');
echo "install.php n'est plus nécessaire : ouvre /launcher/admin/ avec ton compte NounoursAccount admin.";
