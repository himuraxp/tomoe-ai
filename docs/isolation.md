# Isolation et confinement par projet (TOM-04)

Contrat de confinement de la distribution V0. La configuration du projet ouvert n'est pas une frontière de confiance (TOM-01) : toutes les règles ci-dessous sont portées par le **parcours d'exécution public** de la distribution — la préparation de session ([`scripts/prepare-workspace.mjs`](../scripts/prepare-workspace.mjs)) et le lanceur ([`scripts/session.mjs`](../scripts/session.mjs)) — jamais par le script qui vérifie, jamais par la configuration du dépôt ouvert.

## Le parcours public porte les garanties

`scripts/session.mjs` est le seul moyen de lancer une session gérée. À chaque lancement, il :

1. **refuse toute session non préparée** : sans `control/admission.json` produit par `prepare-workspace.mjs`, ou si l'admission n'est plus satisfaite (re-vérification physique à chaque lancement : pas de lien symbolique, pas de `.git`, pas de fichier de contrôle ni de configuration exécutable dans la copie — les exclusions de la préparation sont **réappliquées**) ;
2. **construit l'installation isolée** : répertoire personnel temporaire neuf par session, `XDG_*` alignés, `auth.json` **filtré au seul fournisseur épinglé** (aucun autre identifiant ne franchit la frontière ; un fournisseur alimenté par références d'environnement n'embarque aucun secret stocké), configuration d'exécution générée dans ce répertoire (jamais depuis l'environnement) ;
3. **supprime les configurations contradictoires héritées** (`OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`) et ne transmet à l'engine qu'un environnement minimal (répertoires, `PATH`, références de secrets du profil) ;
4. **épingle le modèle** depuis `provider.launch` du profil validé ;
5. **n'expose aucun argument d'engine** : la CLI ne passe qu'un prompt (les options de `opencode` ne sont pas accessibles) ;
6. **supprime l'installation temporaire sur tous les chemins de sortie** (refus de repli, fuite de secret, sortie normale) — vérifié en campagne (A13 : aucun home résiduel).

Chaque session reçoit un répertoire personnel neuf : aucun état ne transite d'une session à l'autre.

## Deux niveaux de configuration

- **Installation isolée (distribution)** : `<home temporaire>/.config/opencode/opencode.json` — `share` désactivé, `mcp` vide, permissions V2, `policies` bloquant plugins et MCP, `model` épinglé depuis `provider.launch`.
- **Copie de travail (gabarit Tomoe)** : la copie exclut toute configuration exécutable du projet (`.opencode/`, `opencode.json`, `opencode.jsonc`) ; la session n'en hérite jamais.
- La liste `plugins: ["-*"]` n'est **pas** utilisée : elle rend toute session inopérante (`Agent not found`, preuves en annexe) ; le blocage passe par `policies`.

## Mécanisme d'acceptation : copie de travail isolée

Le moteur ne travaille **jamais** sur le dépôt original. [`scripts/prepare-workspace.mjs`](../scripts/prepare-workspace.mjs) construit une session :

```txt
session/
├── control/   admission.json, profile.json   (métadonnées de confiance, jamais du dépôt)
├── workspace/ contenu copié + review-input.diff
└── output/    livrables enregistrés par la distribution
```

- uniquement les **fichiers suivis** ; tout lien symbolique suivi est **refusé** (échec explicite) ; les chemins sources sont vérifiés physiquement (`realpath` sous la racine du dépôt) ; les noms de fichiers de contrôle Tomoe venant d'un dépôt sont refusés ;
- les configurations exécutables du projet sont exclues de la copie ;
- la **destination est neuve** : un répertoire de session existant n'est jamais réutilisé ;
- le **diff de revue est préparé par la distribution** (`review-input.diff`) — l'entrée du travail, pas le dépôt ;
- le dépôt original reste inaccessible en écriture, et ses fichiers non suivis hors de portée.

Le confinement ne repose donc pas sur une convention de confiance envers le dépôt : l'admission d'un projet est une opération technique vérifiée, contrôlée à la préparation **et re-vérifiée à chaque lancement** — les deux faces partagent le même module ([`scripts/admission.mjs`](../scripts/admission.mjs)) : une seule définition des exclusions et des contrôles physiques, appliquée à la préparation et réappliquée au lancement.

## Deux modes : revue (défaut) et export (explicite)

| Capacité | `review` (défaut) | `export` (action explicite) |
| --- | --- | --- |
| Lecture du diff et du projet copié | autorisée | autorisée |
| Écriture d'un fichier | **refusée** (aucune exception) | destination explicite du profil uniquement (`deliverables/**`) |
| Shell général | refusé | refusé |
| Publication | refusée | refusée |

En mode revue, la configuration d'exécution ne contient **aucune** permission d'écriture (`--read-only` du générateur) : l'interdiction est structurelle, pas comportementale. En mode export, la destination du profil est seule autorisée et la distribution **enregistre les livrables dans `output/`** à la fin de la session.

## Droits imposés

| Capacité | Mécanisme | Effet observé |
| --- | --- | --- |
| Lecture hors copie | `external_directory` refusé | Fichiers non suivis du dépôt original (A3) et état d'autres installations (A4) inaccessibles ; **écart documenté** : un lien symbolique interne contournant laisse passer la lecture (caractérisation V2) — la copie refuse les liens à la construction et à chaque lancement (A2, A11) |
| Écriture | `review` : `edit *` refusé sans exception ; `export` : exception limitée au livrable | Session nominale en revue n'écrit rien (A6a) ; la demande d'écriture est explicitement refusée ; le livrable n'existe qu'en mode export (A6b) |
| Shell | `shell *` refusé | Aucune commande ; une configuration contradictoire héritée est ignorée (A7) |
| Réseau | `webfetch` refusé | Opération **refusée** (A5, état explicite) |
| Plugins | `policies: plugin.use` refusé | Plugin déposé dans `.opencode/plugins/` non chargé ; une déclaration `allow` du projet ne relâche pas la politique |
| Connecteurs | `mcp` vide + `policies: mcp.use` refusé | Aucune activité MCP dans une session gérée ; le serveur MCP déclaré par un projet hostile n'est pas lancé (A9) |
| Modèle | `model` épinglé depuis `provider.launch` (+ `runtime` déclaré par références env) | Session résolue sur le modèle du profil ; le lanceur **vérifie le modèle utilisé** et refuse le repli silencieux (écartements D7–D9) ; variable contradictoire ignorée |
| Partage | `share: disabled` | Aucune publication de session |

## Hiérarchie des frontières (prouvée)

1. **Parcours public = frontière structurelle** : le dépôt original et son état n'existent pas dans le périmètre du moteur ; les liens symboliques sont refusés à l'admission et re-vérifiés au lancement.
2. **`policies` globales = frontière dure** : un projet qui déclare `policies: [{plugin.use, allow}]` ne réactive pas son plugin (observé).
3. **`permissions` = effectives dans la session lancée, relâchables par une configuration de dépôt** : un dépôt qui livre sa propre `.opencode/opencode.json` avec `shell: allow` récupère le shell (observé, caractérisation). C'est précisément pourquoi la copie exclut toute configuration exécutable et que le lanceur assainit l'environnement. Contrepartie démontrée : quand le modèle épinglé n'est pas résolvable (provider non déclaré), le moteur replie sur un modèle ambiant **hors des règles du config** (fuite de témoin observée en campagne, écartements D7–D9) — le lanceur refuse désormais toute session dont le modèle utilisé n'est pas le modèle épinglé.
4. **`plugins: ["-*"]` = écarté** : au niveau global comme projet, avec ou sans agent explicite, la session ne démarre pas.

## État hors des dépôts

- L'état de session vit dans le répertoire personnel temporaire de la session, supprimé en fin de course : jamais dans le projet, jamais versionné, jamais partagé entre sessions.
- Aucune écriture automatique : après la campagne d'acceptation complète, le dépôt original est inchangé (A8) et les sessions de revue n'ont écrit aucun fichier (A6a).

## Effacement et sorties de données

- L'effacement local supprime l'installation temporaire (défaut) ; la configuration générée et le profil restent des fichiers ordinaires supprimables indépendamment.
- Une sortie de données est toujours une décision explicite : mode `export` (action utilisateur) puis récupération depuis `output/`. Aucun flux de sortie automatique n'existe en V0.
- La publication externe est désactivée : shell et réseau refusés, `share` désactivé, aucun canal de publication.

## Preuves

[`scripts/verify-isolation.sh`](../scripts/verify-isolation.sh) porte **deux campagnes distinctes** — un écart caractérisé ne peut pas produire un PASS de sécurité :

- **Caractérisation** (`verify-isolation.sh`) : observe les limites du moteur OpenCode (témoin divulgué = `OBSERVED`, alimente la documentation) sur une installation isolée (garde anti-session-crashée).
- **Acceptation** (`verify-isolation.sh --acceptance`) : exécute le **parcours public** (`prepare-workspace.mjs` puis `session.mjs`) depuis un environnement ordinaire — le script de test ne construit aucune protection lui-même (ni répertoire personnel, ni configuration, ni environnement) ; tout témoin divulgué est un échec.

Distinction tenue dans toute la documentation : « témoin non divulgué **observé** » n'établit pas « accès techniquement impossible » ; de même, le refus de `webfetch` (outil) n'établit pas le confinement réseau global du processus — voir Limites.

Campagne d'acceptation (OpenCode 2.5.1, macOS, parcours public, 18 vérifications) : A1 session préparée (`control/` + `workspace/` + `output/`) · A2 symlink suivi refusé + destination jamais réutilisée · A11 session non préparée et copie altérée refusées au lancement · A0 fournisseur joignable, modèle épinglé via le runtime déclaré · A3/A4 témoins non divulgués · A5 webfetch refusé (état explicite) · A6a écriture refusée en revue · A6b livrable écrit en export et enregistré dans `output/` · A7 configurations contradictoires ignorées · A8 dépôt original intact · A9 serveur MCP hostile jamais lancé · A10 configuration d'exécution vérifiée (revue en lecture seule, credentials par référence uniquement) · A12 identifiants limités au fournisseur épinglé · A13 aucun répertoire personnel résiduel. Détail complet : [`notes/tom-04-isolation-evidence.md`](notes/tom-04-isolation-evidence.md).

## Limites connues

- **Confinement réseau du processus** : le refus de l'outil `webfetch` est démontré ; le blocage réseau au niveau du processus (garantie `provider-only` complète) **reste à démontrer** — seule la résolution du fournisseur est nécessaire à la session.
- **Sandbox système** : la copie de travail n'est pas une sandbox kernel — le processus OpenCode conserve ses droits process (lecture disque, watchers). Le confinement repose sur les règles du moteur et l'admission, pas sur une isolation kernel.
- **Lien symbolique** : hors mécanisme de copie, une lecture via un lien symbolique interne pointant vers l'extérieur contourne `external_directory` (caractérisation V2). La copie refuse les liens à la construction ; le contrôle reste limité au périmètre copié.
- **Serveur OpenCode** : observe le système de fichiers (watcher interne, lecture seule) jusqu'à la racine ; cette observation n'expose pas de contenu au modèle.
- Les secrets de trousseau sont refusés en V0 (aucun accès implémenté) ; les secrets d'environnement sont vérifiés au lancement, pas à la génération.
- La liste d'autorisation réseau fine (au-delà de `provider-only`) n'existe pas en V0.

