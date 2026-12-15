# TOM-01 — Usages V0 et limites d'isolation d'OpenCode

Statut : proposition soumise à revue. Version d'OpenCode observée : 2.5.1 (macOS).

## 1. Trois usages génériques candidats

Chaque usage est décrit en termes neutres : entrée, résultat utile, outils indispensables, actions placées sous validation humaine. Le dossier du projet est la seule racine de lecture et d'écriture. Aucun usage ne suppose un compte, un connecteur ou un service externe.

| # | Usage | Entrée | Résultat | Outils indispensables | Sous validation humaine |
| --- | --- | --- | --- | --- | --- |
| U1 | Synthèse d'état de projet | Notes et fichiers du projet | Rapport de statut, enregistré où l'utilisateur choisit | Lecture du dossier projet | Enregistrement hors chemin autorisé, tout envoi externe |
| U2 | Revue locale de changements | Diff de la branche courante | Constats hiérarchisés et propositions de correction | Lecture projet, `git diff` | Création de commit, ouverture de PR, tout push |
| U3 | Préparation d'un livrable ciblé | Spécification courte (ticket) | Patch ou document déposé dans un chemin autorisé | Lecture + écriture limitées au projet, git | Push, publication, toute écriture hors périmètre |

## 2. Parcours V0 retenu

U2 (revue locale) : boucle la plus courte démontrable de bout en bout — profil vide, diff fictif, synthèse, dépôt explicite du brouillon dans un chemin autorisé. C'est le parcours décrit par le plan (TOM-05). U1 et U3 sont des variantes du même socle : lecture du projet plus écriture explicite d'un résultat.

## 3. Cartographie d'exécution (OpenCode 2.5.1)

| Flux | Destination observée | Hors projet ? |
| --- | --- | --- |
| État de session (messages, stockage) | `~/.local/share/opencode` (`opencode.db`, `storage/`, `tool-output/`) | Oui |
| Identifiants fournisseurs | `~/.local/share/opencode/auth.json` | Oui |
| Configuration, plugins, serveurs MCP | `~/.config/opencode` | Oui |
| Pièces jointes et journaux | `~/.local/share/opencode/attachments`, `log/` | Oui |
| Écritures dans le dossier projet | Aucune lors du test (voir preuve ci-dessous) | — |
| Contexte transmis au fournisseur | L'intégralité du contexte de session, vers le fournisseur configuré au profil | n/a (réseau) |

Preuve empirique (2026-12-15) : projet fictif neuf (`git init`, un fichier de test), session `opencode run` complète exécutée de bout en bout. Aucun fichier créé ni modifié dans le projet ; `git status --porcelain` reste vide après la session. L'état de session atterrit uniquement sous `~/.local/share/opencode`.

Mécanismes de confinement disponibles dans OpenCode :

- Bloc `permission` de la configuration : `edit`, `bash` par motif, `webfetch` par domaine, `external_directory`.
- Clé `share` (partage public d'une session) : désactivable, le réglage de référence observé est `disabled`.
- Serveurs MCP et plugins : déclarés explicitement dans la configuration, jamais implicites.

## 4. Limites observées

1. Pas de bac à sable système : outils, MCP et plugins s'exécutent avec les droits de l'utilisateur. Un confinement par motif de configuration n'est pas une garantie du noyau.
2. Le contexte de session part intégralement au fournisseur configuré : le choix du fournisseur est une décision de confidentialité, pas seulement technique.
3. Plugins et serveurs MCP échappent aux permissions de type shell : ce sont des codes locaux de confiance.
4. Les contrôles CI de GitHub s'exécutent après le push : des protections doivent aussi agir avant l'envoi (contrôles locaux, revue humaine).
5. La mémoire durable n'existe pas dans le socle : tout ajout (MCP, plugin) recrée le risque de fuite s'il n'est pas confiné, notamment s'il écrit dans un dépôt versionné.

## 5. Mesures imposées pour Tomoe V0

- Le profil est la source unique du fournisseur, du modèle et des références aux secrets ; jamais de secret dans les fichiers versionnés.
- Permissions par défaut : lecture et écriture limitées à la racine du projet, `share: disabled`, `webfetch` sur liste d'autorisation, `bash` en demande explicite hors du projet.
- Serveurs MCP optionnels par profil, installés depuis un fichier de verrouillage local, sans résolution réseau à l'exécution.
- Plugins provisionnés par la distribution uniquement, pas d'installation ad hoc.
- Aucune écriture automatique dans le dépôt : tout livrable est une action explicite vers un chemin autorisé.
- Contrôles pré-push locaux (contenu des commits, exemples) en complément de la CI.

## 6. Capacités à désactiver tant que non confinées

- Partage public de session (`share`).
- Serveur MCP non déclaré par le profil.
- Navigateur piloté avec le profil utilisateur réel (authentifié).
- Plugins communautaires non vérifiés.
- Mémoire durable inter-projets.

## 7. Provenance des dépendances envisagées

- OpenCode : binaire officiel, version épinglée par la distribution (2.5.1 à date).
- Fournisseur de modèle : choisi au profil, clé fournie par l'environnement ou un gestionnaire de secrets.
- Serveurs MCP : paquets épinglés par fichier de verrouillage local, installés hors exécution.
- Aucune autre dépendance d'exécution pour le socle V0.

## 8. Plateformes candidates

macOS et Linux (chemins XDG, shell POSIX) en V0. Windows différé : chemins, shell et politique d'exécution différents ; repositionné après TOM-04.

## 9. Champs ouverts pour la revue

- Le choix d'OpenCode comme moteur est validé par le plan ; cette note ne le remet pas en cause.
- Le contrat de profil (TOM-02) figera le test automatisé sur fournisseur fictif et la couverture multi-fournisseurs.
