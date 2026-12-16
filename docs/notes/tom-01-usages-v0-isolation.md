# TOM-01 — Usages V0 et limites d'isolation d'OpenCode

Statut : révisée après revue du tour 1 (verdict ITERATE). Observations établies sur une installation de référence d'OpenCode, décrite dans l'[annexe](tom-01-usages-v0-isolation-annexe.md) (macOS, arm64). Annexe : [matrice de vérification T1–T7](tom-01-usages-v0-isolation-annexe.md).

Chaque affirmation porte un niveau de connaissance : **Observé** (vérifié sur l'installation de référence, voir [annexe](tom-01-usages-v0-isolation-annexe.md)), **Documenté** (source officielle), **Exigé** (garantie à apporter par Tomoe), **Non vérifié** (hypothèse à confirmer).

## 1. Usages génériques

| # | Usage | Entrée | Résultat | Outils indispensables | Sous validation humaine |
| --- | --- | --- | --- | --- | --- |
| U1 | Synthèse d'état de projet | Notes et fichiers du projet | Rapport de statut, enregistré où l'utilisateur choisit | Lecture du dossier projet | Enregistrement hors chemin autorisé, tout envoi externe |
| U2 | Revue locale de changements | Diff de la branche courante | Constats hiérarchisés et propositions de correction | Lecture projet, `git diff` | Création de commit, ouverture de PR, tout push |
| U3 | Préparation d'un livrable ciblé | Spécification courte (ticket) | Patch ou document déposé dans un chemin autorisé | Lecture + écriture limitées au projet, git | Push, publication, toute écriture hors périmètre |

Le dossier du projet est la seule racine de lecture et d'écriture. Aucun usage ne suppose un compte, un connecteur ou un service externe.

## 2. Parcours V0

U2 (revue locale) est l'unique parcours de référence de la V0. U1 et U3 restent des extensions potentielles du même socle : lecture du projet plus écriture explicite d'un résultat. Aucun besoin fonctionnel de MCP, de navigation web ou de plugin communautaire pour U2. La mémoire durable reste différée.

## 3. Politique restrictive V0

Toute capacité dont le confinement reste indémontré demeure désactivée.

| Capacité | Politique V0 |
| --- | --- |
| `edit` | Refusé par défaut ; écriture explicitement autorisée pour un livrable ciblé |
| `shell` | Refusé par défaut |
| `external_directory` | Refusé |
| `webfetch` | Refusé par défaut |
| MCP | Désactivé par défaut |
| Plugins tiers | Désactivés |
| `share` | Désactivé |
| Lecture du projet | Autorisée dans le périmètre défini |
| Consultation du diff | Autorisée par un mécanisme contrôlé |
| Fournisseur | Un adaptateur générique, configuré explicitement au profil |

La configuration du projet ouvert est considérée comme non fiable : la politique de sécurité est imposée par la distribution depuis un environnement qu'elle maîtrise, jamais par la configuration du dépôt ouvert. Les règles de plugins sont ordonnées et une déclaration ultérieure du projet peut réactiver un plugin ; deux plugins intégrés (`opencode.config.policy`, `opencode.provider.opencode`) ignorent toute désactivation. Toute capacité réactivable par le projet reste désactivée tant que cette propriété n'est pas garantie ; la démonstration du confinement appartient à TOM-04. Une liste d'autorisation réseau pourra être envisagée ultérieurement, lorsqu'un usage concret la justifiera.

Le choix de cette politique s'appuie sur la matrice de vérification (annexe) : les règles fines d'écriture se contournent par le shell tant que celui-ci reste autorisé (T4), et la combinaison `edit` + `shell` en refus bloque l'écriture, y compris contre des tentatives de contournement par sous-agents ou automatisations (T4c). Le blocage des plugins s'opère par des politiques globales imposées par la distribution (`policies`, refus de `plugin.use` et `mcp.use`) : la liste `plugins: ["-*"]`, globale comme projet, rend la session inopérante — la session ne démarre plus (`Error: Agent not found: "build"`) et le plugin n'est jamais évalué (T5b, réinterprété après TOM-04).

## 4. Ce qu'OpenCode ne fournit pas par défaut au moment de la mesure

- Aucune isolation hors projet : lecture et écriture extérieures à la racine réussissent sans invite (T2, T3 ; conforme à la documentation sur les répertoires externes).
- Les plugins de tout dossier `.opencode/plugins/` découvert sont chargés implicitement, y compris ceux du projet ouvert (T5 ; conforme à la documentation).
- Le shell s'exécute avec l'autorité complète de l'utilisateur sur le système de fichiers, les processus et le réseau (documenté).
- Le contexte de session est transmis au fournisseur de modèle configuré (documenté) ; le contenu exact transmis reste non vérifié.
- Un fournisseur peut être opérationnel sans aucune configuration fichier **dans le périmètre isolé du test** (T1, observé) — la cause racine, établie après TOM-04 : l'isolation par seules variables XDG laissait la configuration globale lisible sous HOME, et c'est elle que les sessions chargeaient ; une isolation XDG seule est donc invalide. TOM-04 apporte l'isolation par HOME éphémère qui supprime ce contournement.
- Aucun bac à sable système : le confinement par configuration n'est pas une garantie du noyau (documenté).

## 5. Mesures imposées pour Tomoe V0

- Le profil est la source unique du fournisseur, du modèle et des références aux secrets ; jamais de secret dans les fichiers versionnés, et neutralisation explicite de l'héritage de variables d'environnement de clés (T1).
- Permissions imposées par la distribution (jamais par le projet ouvert), au format V2 (tableau de règles) : `edit` refusé par défaut avec écriture explicitement autorisée pour le livrable, `shell` refusé, `external_directory` refusé, `webfetch` refusé, `share` désactivé, et politiques globales bloquant plugins et MCP (`policies` : `plugin.use` et `mcp.use` en refus) — `plugins: ["-*"]` n'est pas utilisée (elle rend la session inopérante, annexe T5b).
- Serveurs MCP optionnels par profil, installés depuis un fichier de verrouillage local, sans résolution réseau à l'exécution.
- Aucune écriture automatique dans le dépôt : tout livrable est une action explicite vers un chemin autorisé.
- Contrôles pré-push locaux (contenu des commits, exemples) en complément de la CI, qui s'exécute après le push.

## 6. Capacités à désactiver tant que non confinées

- Partage public de session (`share`).
- Serveur MCP non déclaré par le profil.
- Navigateur piloté avec le profil utilisateur réel (authentifié).
- Plugins tiers et communautaires, tant que leur blocage systématique n'est pas démontré sur toutes les surfaces de configuration (les deux plugins intégrés de politique restent actifs par conception du socle).
- Mémoire durable inter-projets.

## 7. Provenance des dépendances

- OpenCode : paquet npm officiel `@opencode/cli`, binaires embarqués par plateforme (Mach-O arm64 observé), projet source `sst/opencode`, licence MIT. La version de l'installation de référence est décrite dans l'[annexe](tom-01-usages-v0-isolation-annexe.md). Vérification d'intégrité (épinglage de version et empreinte contrôlée à la distribution) : exigé au TOM-07.
- Fournisseur de modèle : un adaptateur générique, configuré explicitement au profil ; clé fournie par l'environnement ou un gestionnaire de secrets. La couverture multi-fournisseurs est reportée après la V0.
- Serveurs MCP : paquets épinglés par fichier de verrouillage local, installés hors exécution.
- Aucune autre dépendance d'exécution pour le socle V0.

## 8. Plateformes candidates

macOS et Linux (chemins XDG, shell POSIX) sous réserve des résultats de TOM-04. Windows différé : chemins, shell et politique d'exécution différents.

## 9. Champs ouverts pour la revue

- Le contrat de profil (TOM-02) figera le test automatisé sur fournisseur fictif derrière l'adaptateur générique ; un seul fournisseur opérationnel en V0.
- L'inventaire exhaustif des destinations réseau d'une session reste non vérifié ; un contrôle par proxy local est envisageable dans TOM-06 si le besoin est confirmé.
