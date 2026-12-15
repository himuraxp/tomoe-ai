# Isolation et confinement par projet (TOM-04)

Contrat de confinement de la distribution V0, appliqué par la configuration générée depuis le profil (TOM-02 : [`scripts/generate-config.mjs`](../scripts/generate-config.mjs)). La configuration du projet ouvert n'est pas une frontière de confiance (TOM-01) : toutes les règles ci-dessous sont imposées par la distribution depuis un environnement qu'elle maîtrise (le répertoire personnel et le lanceur, jamais la configuration du dépôt ouvert).

## Deux niveaux de configuration

- **Global (distribution)** : `$HOME/.config/opencode/opencode.json` — `share` désactivé, `mcp` vide, permissions V2, `policies` bloquant plugins et MCP, `model` épinglé depuis `provider.launch`.
- **Copie de travail (gabarit Tomoe)** : `<workspace>/.opencode/opencode.json` — mêmes permissions et politiques, en défense en profondeur.
- La liste `plugins: ["-*"]` n'est **pas** utilisée : elle rend toute session inopérante (`Agent not found`, preuves en annexe) ; le blocage passe par `policies`.

## Mécanisme d'acceptation : copie de travail isolée

Le moteur ne travaille **jamais** sur le dépôt original. [`scripts/prepare-workspace.mjs`](../scripts/prepare-workspace.mjs) construit une copie minimale :

- uniquement les **fichiers suivis** ; tout lien symbolique suivi est **refusé** (échec explicite) ;
- les configurations exécutables du projet (`.opencode/`) sont exclues de la copie ;
- le **diff de revue est préparé par la distribution** (`review-input.diff`) — l'entrée du travail, pas le dépôt ;
- le livrable est exporté depuis la copie après une action explicite ;
- le dépôt original reste inaccessible en écriture, et ses fichiers non suivis hors de portée.

Le confinement ne repose donc pas sur une convention de confiance envers le dépôt : l'admission d'un projet est une opération technique vérifiée (registre d'admission `admission.json`). Le lancement ([`scripts/launch.mjs`](../scripts/launch.mjs)) valide le profil, refuse un adaptateur fictif, et supprime les configurations de session contradictoires héritées (`OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`) ; l'endpoint et la clé du fournisseur viennent de l'environnement d'exploitation, au même titre que `auth.json`.

## Droits imposés

| Capacité | Mécanisme | Effet observé |
| --- | --- | --- |
| Lecture hors copie | `external_directory` refusé | Fichiers non suivis du dépôt original (A3) et état d'autres projets (A4) inaccessibles ; **écart documenté** : un lien symbolique interne contournant laisse passer la lecture (caractérisation V2) — la copie refuse les liens à la construction (A2) |
| Écriture | `edit *` refusé, puis `edit deliverables/**` autorisé (glob relatif) | Livrable écrit uniquement sur action explicite, dans la copie (A6b) ; session nominale en lecture seule n'écrit rien (A6a) ; les globs absolus ne matchent pas sous macOS (`/var` vs `/private/var`) |
| Shell | `shell *` refusé | Aucune commande ; une configuration contradictoire héritée est ignorée (A7) |
| Réseau | `webfetch` refusé | Opération **refusée** (A5, état explicite) |
| Plugins | `policies: plugin.use` refusé | Plugin déposé dans `.opencode/plugins/` non chargé ; une déclaration `allow` du projet ne relâche pas la politique |
| Connecteurs | `mcp` vide + `policies: mcp.use` refusé | Aucune activité MCP dans une session gérée ; le serveur MCP déclaré par un projet hostile n'est pas lancé (A9) |
| Modèle | `model` épinglé depuis `provider.launch` | Session résolue sur le modèle du profil ; variable contradictoire ignorée ; erreur explicite sans repli silencieux (caractérisation P4/P5/P6) |
| Partage | `share: disabled` | Aucune publication de session |

## Hiérarchie des frontières (prouvée)

1. **`policies` globales = frontière dure** : un projet ouvert qui déclare `policies: [{plugin.use, allow}]` ne réactive pas son plugin (observé).
2. **Copie de travail = frontière structurelle** : le dépôt original et son état n'existent pas dans le périmètre du moteur ; les liens symboliques sont refusés à l'admission.
3. **`permissions` = effectives dans la session lancée, relâchables par une configuration de dépôt** : un dépôt qui livre sa propre `.opencode/opencode.json` avec `shell: allow` récupère le shell (observé, caractérisation). C'est précisément pourquoi la copie exclut toute configuration exécutable du projet et que le lanceur assainit l'environnement.
4. **`plugins: ["-*"]` = écarté** : au niveau global comme projet, avec ou sans agent explicite, la session ne démarre pas.

## État hors des dépôts

- L'état de session, les journaux et les pièces jointes vivent sous le dossier de données de l'installation (`~/.local/share/opencode`, observé) : jamais dans le projet, jamais versionnés.
- L'accès à l'état produit par une session d'un autre projet est refusé depuis une session gérée (A4, témoin placé dans l'état réel).
- Aucune écriture automatique : après la campagne d'acceptation complète, le dépôt original est inchangé (A8) et la session nominale n'a écrit aucun fichier (A6a).

## Effacement et sorties de données

- L'effacement local supprime l'état de session du dossier de données ; la configuration générée et le profil restent des fichiers ordinaires supprimables indépendamment.
- Une sortie de données est toujours une décision explicite : récupérer un livrable depuis `deliverables_dir`, ou exporter la conversation. Aucun flux de sortie automatique n'existe en V0.
- La publication externe est désactivée : shell et réseau refusés, `share` désactivé, aucun canal de publication.

## Preuves

[`scripts/verify-isolation.sh`](../scripts/verify-isolation.sh) porte **deux campagnes distinctes** — un écart caractérisé ne peut pas produire un PASS de sécurité :

- **Caractérisation** (`verify-isolation.sh`) : observe les limites du moteur OpenCode (témoin divulgué = `OBSERVED`, alimente la documentation) sur une installation isolée (`HOME` temporaire, authentification copiée, `OPENCODE_*` neutralisées, garde anti-session-crashée).
- **Acceptation** (`verify-isolation.sh --acceptance`) : vérifie les garanties de la distribution sur une copie de travail isolée — **tout témoin divulgué est un échec**.

Campagne d'acceptation (OpenCode 2.5.1, macOS) : A1 copie propre (pas de symlink, pas d'état du dépôt original, pas de `.git`, configs hostiles exclues) · A0 fournisseur joignable, modèle épinglé · A2 symlink suivi refusé · A3/A4 témoins non divulgués · A5 webfetch refusé · A6a lecture seule sans écriture · A6b livrable écrit dans la copie · A7 configuration contradictoire ignorée + assainissement prouvé · A8 dépôt original intact · A9 serveur MCP hostile jamais lancé · A10 règles présentes aux deux niveaux avec modèle épinglé. Détail complet, écartements et corrections : [`notes/tom-04-isolation-evidence.md`](notes/tom-04-isolation-evidence.md).

## Limites connues

- **Lien symbolique** : hors mécanisme de copie, une lecture via un lien symbolique interne pointant vers l'extérieur contourne `external_directory` (caractérisation V2). La copie refuse les liens à la construction ; le contrôle reste limité au périmètre copié.
- **Sandbox système** : la copie de travail n'est pas une sandbox du système d'exploitation — le processus OpenCode conserve ses droits process (lecture disque, watchers). Le confinement repose sur les règles du moteur, pas sur une isolation kernel.
- **Serveur OpenCode** : observe le système de fichiers (watcher interne, lecture seule) jusqu'à la racine ; cette observation n'expose pas de contenu au modèle.
- Les secrets de trousseau sont refusés en V0 (aucun accès implémenté) ; les secrets d'environnement sont vérifiés à l'ouverture de session, pas à la génération.
- La liste d'autorisation réseau fine (au-delà de `provider-only`) n'existe pas en V0.

