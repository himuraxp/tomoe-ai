# TOM-03 — Installation, mise à jour et désinstallation reproductibles (design v2)

Statut : design validé par la revue externe (boucle v3, tour 1 : **GO DESIGN**) avec ajustements intégrés ci-dessous ; implémentation en cours.

## Décisions de cadrage (tour 1, revue externe)

1. **Copie vérifiée** retenue — mesures : liste explicite des fichiers distribuables (un `git status` propre ne suffit pas à exclure les fichiers ignorés), copie depuis les seuls fichiers **suivis**, commit source identifié, SHA-256 des fichiers installés, symlinks refusés, **remplacement complet** de la distribution à chaque mise à jour.
2. **Invocation explicite** : `~/.tomoe/bin/tomoe` — aucune modification automatique des fichiers de configuration du shell (`.zshrc`, `.bashrc`, …). Une intégration PATH facultative pourra être proposée plus tard, jamais imposée.
3. **Empreinte OpenCode dès TOM-03** (mécanique) : version installée, binaire effectivement utilisé, SHA-256 calculé localement, détection d'une modification ultérieure. La provenance de confiance et les empreintes officielles restent TOM-07. Prérequis : **version minimale de Node.js** vérifiée avant toute mutation.
4. **Schéma de profil** : refus de tout changement de `schema_version` en V0. Une évolution de version Tomoe reste possible si les profils restent valides — avant activation d'une mise à jour : revalidation de **tous** les profils existants avec la nouvelle distribution, refus si un profil devient incompatible, installation précédente conservée opérationnelle. Aucune migration implicite.
5. **Profils** : `~/.tomoe/profiles/` (racine unique, `--home` remplace intégralement la racine).

## Ajustement architectural (tour 1) : mise à jour atomique par releases

Écrire le manifest en dernier ne garantit pas la cohérence d'une mise à jour interrompue (la distribution précédente peut être partiellement remplacée). Layout retenu :

```txt
~/.tomoe/
├── bin/tomoe                 point d'entrée (résout la release active)
├── manifest.json             désigne la version active (contrat ci-dessous)
├── releases/<id>/            scripts/, schemas/, adapters/ — préparée et vérifiée AVANT activation
├── releases/<précédente>/    conservée jusqu'à la prochaine mise à jour réussie
├── profiles/                 profils locaux
├── state/                    état local Tomoe
└── staging/                  préparation d'une release avant vérification/activation
```

Activation = écriture atomique du manifest désignant la release active. Une mise à jour interrompue laisse l'ancienne release active et opérationnelle. Rollback utilisateur : facultatif en V0.

## Contrat du manifest

`manifest_version`, `distribution_version`, `source_commit`, `active_release`, `profile_schema_version`, `installed_at`, `opencode.version`, `opencode.sha256`, `managed_files` (chemins relatifs + SHA-256). Aucune valeur secrète, aucun contenu de profil, aucun historique de session.

## Désinstallation (portée du tour 1)

| Ressource | Uninstall | Uninstall --purge |
| --- | --- | --- |
| Distribution gérée (releases, staging) | Supprimée | Supprimée |
| Lanceur géré (bin/tomoe) | Supprimé | Supprimé |
| Manifest | Supprimé | Supprimé |
| Profils locaux | Conservés | Supprimés après confirmation |
| État local Tomoe (state/) | Conservé | Supprimé après confirmation |
| Livrables exportés dans les projets | Conservés | Conservés |
| Fichiers utilisateur inconnus | Conservés | Conservés |
| Installation OpenCode externe, secrets système, clone source | Conservés | Conservés |

La purge porte exclusivement sur les données appartenant à Tomoe. Le désinstallateur refuse tout chemin du manifest qui sort physiquement de la racine autorisée ; un fichier géré modifié localement est signalé et **préservé par défaut**.

## Matrice d'acceptation (revue externe, tour 1)

| Test | Scénario | Résultat attendu |
| --- | --- | --- |
| I01 | Installation propre | Distribution opérationnelle |
| I02 | Seconde installation identique | Aucun changement fonctionnel |
| I03 | Déplacement du clone | Installation toujours utilisable |
| I04 | Deux installations indépendantes | Profils et états distincts |
| I05 | Source Git modifiée | Refus avant mutation |
| I06 | Interruption de l'installation | Reprise propre |
| I07 | Interruption de la mise à jour | Ancienne version opérationnelle |
| I08 | Mise à jour compatible | Profils intacts |
| I09 | Schéma incompatible | Refus sans mutation |
| I10 | Fichier géré altéré | Détection explicite |
| I11 | Désinstallation standard | Données utilisateur conservées |
| I12 | Purge confirmée | Données Tomoe supprimées |
| I13 | Manifest invalide ou chemin extérieur | Refus de suppression dangereuse |
| I14 | Binaire OpenCode modifié | Divergence détectée |
| I15 | Fichier ignoré présent dans le clone | Absent de la distribution |

## Périmètre (plan de la V0)

Installer, mettre à jour et désinstaller de façon reproductible. Critères de sortie couverts :

- Deux installations propres démarrent avec des profils différents (le test automatisé utilise le fournisseur fictif).
- Installation et mise à jour fonctionnent après interruption.
- La désinstallation traite séparément les fichiers gérés par Tomoe et les données que l'utilisateur souhaite conserver.

## Principe

Le clone (ou l'archive de version) est la **source** ; l'installation est un **état local reproductible** qui vit hors du clone et des projets. L'installation ne dépend jamais de la présence du clone après sa réalisation (option retenue : copie vérifiée par empreintes, pas référence au clone).

## Layout d'installation (proposition)

```txt
~/.tomoe/
  manifest.json          version installée, source (commit épinglé), date, empreintes sha256 de chaque fichier géré
  bin/tomoe              point d'entrée : lance scripts/session.mjs de l'installation
  dist/                  fichiers gérés copiés depuis la source (scripts/, schemas/, adapters/)
  profiles/<name>.json   profils locaux (hors clone, jamais écrasés par une mise à jour)
```

- L'état d'exécution des projets reste où le met TOM-04 (sessions préparées, HOME éphémère) : rien ne change côté session.
- `manifest.json` est la liste canonique des fichiers gérés : la désinstallation ne supprime **que** ces fichiers.

## Installateur

`scripts/install.mjs --source <dir> --home <dir> [--profile <file>]` :

1. Vérifie la source : checkout propre (`git status --porcelain` vide), commit épinglé identifiable, fichiers de la liste canonique présents.
2. Vérifie le binaire OpenCode épinglé : version + empreinte sha256 (mécanique préparée pour TOM-07 ; la version de référence est déclarée dans le manifest).
3. Copie les fichiers gérés **atomiquement** (écriture en temporaire + rename) dans `dist/`.
4. Écrit `manifest.json` **en dernier** : un manifest absent ou incomplet signifie « installation à refaire » (reprise après interruption sans état à moitié valide).
5. Installe le profil si fourni (validation par le contrat TOM-02 ; un profil invalide interrompt l'installation avec l'erreur explicite).

Idempotent : réinstaller remplace exactement les fichiers gérés, ne touche jamais aux profils.

## Mise à jour

`scripts/install.mjs --update --source <dir>` : même chemin que l'installation, remplacement des fichiers gérés à la nouvelle version, profils préservés, manifest mis à jour. Aucune migration silencieuse : un changement de version du schéma de profil est refusé avec l'erreur explicite (le contrat exige une migration démontrée, pas supposée).

## Désinstallation

`scripts/uninstall.mjs [--purge]` :

- Défaut : supprime les fichiers gérés du manifest (`dist/`, `bin/`, `manifest.json`) et **conserve** `profiles/` + tout livrable produit par les sessions.
- `--purge` : supprime tout `~/.tomoe/` après confirmation explicite.

## Tests (suite `scripts/test-install.mjs` + campagne `--acceptance`)

- HOME éphémère (pattern `session.mjs`) : install → session fictive démarre (fournisseur fictif) → désinstall → rien ne subsiste hors profils conservés.
- Deux installations avec profils différents démarrent chacune sur son modèle (critère de sortie).
- Interruption simulée pendant l'installation → relance propre (aucun état à moitié valide accepté).
- Mise à jour : fichiers gérés remplacés, profils intacts, manifest cohérent.
- Tentative d'installation depuis une source sale (fichiers non suivis, commit inconnu) refusée.

## Questions ouvertes pour la revue externe

1. Copie vérifiée (retenue) vs référence au clone : quels risques voit-on à la copie ?
2. Le point d'entrée `bin/tomoe` doit-il vivre dans le PATH de l'utilisateur (création d'un lien) ou rester invoqué par chemin explicite ?
3. Le manifest doit-il porter l'empreinte du binaire OpenCode dès TOM-03 (mécanique) alors que l'épinglage complet est exigé au TOM-07 ?
4. La mise à jour doit-elle pouvoir changer la version du schéma de profil (refus proposé) ou jamais en V0 ?
5. Placement des profils : `~/.tomoe/profiles/` (retenue) vs `$XDG_CONFIG_HOME/tomoe/profiles/` ?

## Corrections de la revue tour 2 (implémentées)

- **Releases immuables** : une release existante intacte est réutilisée sans mutation ; divergente, elle est refusée (réparation explicite exigée) ; le lanceur est remplacé après l'activation ; le nettoyage des anciennes releases n'intervient qu'après une activation réussie. L'ancienne version active reste opérationnelle pendant toute installation ou mise à jour interrompue.
- **Confinement physique** : les racines et les chemins gérés sont vérifiés par `realpath` avant toute opération destructive (un chemin qui résout hors de la release est refusé) — les contrôles lexicaux ne suffisent pas.
- **Inventaire par release** : chaque release porte son propre `inventory.json` (fichiers gérés + empreintes) ; la désinstallation supprime par inventaire — une release sans inventaire lisible est préservée (appartenance non établie) ; les fichiers gérés modifiés localement sont signalés et préservés dans toutes les releases.
- **Purge limitée à Tomoe** : la purge supprime la distribution, les profils et l'état ; tout fichier inconnu est préservé (et signalé) ; un manifeste absent ou illisible fait refuser la désinstallation ET la purge (l'appartenance ne peut pas être établie).
- **Moteur vérifié = moteur exécuté** : `bin/tomoe` vérifie l'empreinte du binaire puis transmet son chemin absolu à `session.mjs` (`TOMOE_OPENCODE`) ; un chemin inexistant est refusé ; test à deux moteurs fictifs distincts (celui sélectionné s'exécute, celui du PATH jamais).
- **Idempotence de l'installation** : même version, fichiers intacts → succès sans mutation ; nouvelle version sans `--update` → refus explicite ; installation divergente → diagnostic explicite.
- **Profils** : un profil existant n'est jamais écrasé automatiquement (identique → aucune mutation, différent → refus), y compris en mise à jour avec `--profile`.
- **Matrice étendue (17/17 PASS)** : I02 (double installation sans mutation), I10 (altération préservée dans une release précédente via son inventaire), I12 (fichier inconnu survit à la purge ; home supprimé si rien d'inconnu), I13 (chemin physique extérieur refusé + manifeste illisible refuse aussi la purge), I14 (deux moteurs fictifs), I16 (staging préparé non activé ne casse jamais l'active), I17 (non-écrasement des profils).

## Corrections de la revue tour 3 (implémentées)

- **Moteur vérifié = moteur exécuté, de bout en bout** : `bin/tomoe` transmet désormais explicitement le chemin absolu du moteur vérifié à `session.mjs` (`TOMOE_OPENCODE` dans l'environnement du spawn) ; I14 traverse le lanceur installé (deux moteurs fictifs : seul le moteur explicitement vérifié s'exécute, celui résolu du PATH jamais).
- **Nettoyage après activation, par inventaire** : le nettoyage des anciennes releases intervient après la bascule du manifest et le remplacement du lanceur, via le même module que le désinstallateur (`scripts/release-inventory.mjs`) : suppression par inventaire, fichiers modifiés préservés, releases sans inventaire lisible préservées, confinement physique `realpath` (I18 : trois versions successives, fichier altéré de la plus ancienne préservé par son inventaire).
- **Reprise lanceur absent** : la réinstallation d'une même version intacte vérifie désormais le lanceur installé à la racine ; absent ou divergent, il est restauré (et `bin/tomoe --check` redevient fonctionnel) — I19 couvre la fenêtre d'interruption entre activation du manifest et remplacement du lanceur.

## Corrections de la revue tour 4 (implémentées)

- **Confinement de la racine de release** : avant toute lecture d'inventaire ou suppression, la position physique réelle (`realpath`) de la release doit correspondre exactement à son emplacement attendu sous la racine physique `releasesRoot` (principe `verifySessionRoots` de TOM-04) — une release redirigée est préservée et signalée, jamais traversée.
- **Inventaires structurellement invalides refusés** : toute entrée sans chemin ou sans empreinte SHA-256 valide invalide tout l'inventaire — la release est préservée et signalée ; l'absence d'empreinte n'autorise jamais une suppression.
- **Matrice 21/21 PASS** (I20 : release redirigée préservée, cible extérieure intacte ; I21 : inventaire à empreinte invalide → aucun fichier supprimé).
