# Parcours de revue locale

Ce document décrit le parcours V0 : examiner les changements non commités d’un projet et enregistrer un brouillon de synthèse, sans jamais modifier le projet ni commiter.

## Vue d’ensemble

```
tomoe review --repo <projet>
  ├── admission du projet (contenu contrôlé, configs exécutables exclues)
  ├── préparation d’un espace isolé (copie + diff, HOME éphémère)
  ├── session en lecture seule, moteur épinglé par le profil
  └── enregistrement du résultat (statut explicite, state du projet, hors clone)

tomoe export --repo <projet> --last
  └── recopie du résultat enregistré dans deliverables_dir du profil
      (fichier non tracké, jamais commité par Tomoe)
```

Les détails d’isolation (admission, HOME éphémère, permissions) sont décrits dans [isolation.md](isolation.md).

## Sessions

Chaque revue est enregistrée dans `~/.tomoe/state/projects/<clé-projet>/sessions/<identifiant>/` :

| Contenu | Rôle |
| --- | --- |
| `output/review.md` | Le rapport de revue (écrit seulement si la session a réussi) |
| `output/result.json` | Le statut explicite de la session (succès/échec, modèle vérifié, horodatage à la milliseconde) |
| `output/diagnostics.log` | Les diagnostics du moteur (stderr ; jamais exportés) |
| `control/review-meta.json` | Métadonnées (projet, profil, instruction, dossier autorisé, horodatage) |
| `control/admission.json` | La décision d’admission du projet |
| `control/profile.json` | Le profil réécrit pour la session |

La clé projet est `nom-empreinte` : le nom du dossier plus l’empreinte SHA-256 du **chemin canonique** (les liens symboliques et les chemins relatifs désignent le même projet). Les sessions d’un projet ne sont jamais visibles depuis un autre projet.

### Statut de la session

Une session n’est réussie que si toutes les conditions sont réunies : processus terminé avec le code 0, aucun refus explicite du moteur, rapport non vide, résultat enregistré, statut `success` écrit en dernier dans `output/result.json` (le rapport est écrit avant la publication du statut ; une session interrompue reste inexportable et ignorée par `--last`). L’export n’accepte qu’une session au statut `success`, avec ou sans `--last`.

Le niveau de preuve du modèle épinglé dépend de l’adaptateur :

| Propriété | Adaptateur fictif | Fournisseur réel |
| --- | --- | --- |
| Modèle configuré | Vérifié | Vérifié (config verrouillée de la session) |
| Identifiant rapporté par le moteur | Vérifié strictement (`engine-header`) | Indisponible (`model_reported` : null) |
| Refus explicite du moteur | Détecté | Détecté (événement `error`) |
| Modèle effectivement exécuté | Confirmé par l’en-tête simulé | Non confirmé indépendamment (V0) |

Le fictif rapporte son identité en en-tête et tout écart est refusé ; le réel est piloté par la config verrouillée de la session et échoue explicitement sur un modèle indisponible. L’évaluation d’une preuve complémentaire via les métadonnées de session est reportée à TOM-06.

Le rapport (`output/review.md`) contient la synthèse métier du moteur : les en-têtes techniques, les diagnostics et les séquences ANSI en sont exclus dès la collecte (ils restent dans `diagnostics.log`). Le brouillon exporté est l’exact rapport enregistré.

### Espace de travail

La copie du projet est purgée après la session, en cas de succès comme d’échec ; seuls le statut, les diagnostics et les métadonnées sont conservés. `review --keep-workspace` conserve la copie pour un diagnostic explicite (à effacer après usage).

## Instruction de revue

Sans `--prompt`, Tomoe utilise l’instruction générique de la distribution (`scripts/review-instruction.md`) : synthèse factuelle des changements, distinction constats/hypothèses, recommandations proportionnées, lecture seule. Un `--prompt` explicite la remplace et est enregistré dans les métadonnées.

## Export du brouillon

`tomoe export --repo <projet> [--session <id> | --last] [--out <nom>]` recopie le résultat **déjà enregistré** — aucun nouveau tour de moteur. Sélection :

| Invocation | Comportement |
| --- | --- |
| `--last` | Dernière revue réussie du projet pour le profil `default` |
| `--last --profile <nom>` | Dernière revue réussie de ce profil |
| `--session <id>` | Revue explicitement identifiée et réussie (fonctionne sans le fichier profil) |
| `--last --session <id>` | Refus (sélecteurs contradictoires) |

Le classement repose sur l’horodatage de fin à la milliseconde, avec départage déterministe par l’identifiant de session.

Contraintes de destination :

- sous-répertoire **strict** du projet d’origine (la racine du projet elle-même est refusée) ;
- identique au dossier autorisé par la revue (vérifié par rapport à l’autorisation enregistrée dans les métadonnées) ;
- un livrable existant n’est jamais écrasé silencieusement ;
- le brouillon est un fichier non tracké : Tomoe n’exécute aucun `git add`, `git commit` ou `git push`.

## Scénario fictif

`examples/fictive-project/` contient un scénario reproductible : un gestionnaire de tâches (baseline commitée) et un patch appliqué sans commit. La référence d’évaluation est dans `expected-review.md`.

```bash
PROJECT=$(node examples/fictive-project/setup.mjs --profile ~/.tomoe/profiles/default.json | tail -1)
~/.tomoe/bin/tomoe review --repo "$PROJECT"
~/.tomoe/bin/tomoe export --repo "$PROJECT" --last
```

`setup.mjs` crée un dépôt Git indépendant **hors du clone**, commite la baseline avec une identité fictive, applique `changes.patch` sans le committer, crée `deliverables/`, puis prépare le profil de démonstration pointé sur le projet généré (`--profile <chemin>`). Avec l’adaptateur `fictive`, aucune clé, aucune variable d’environnement et aucun appel réseau ne sont nécessaires ; le moteur produit une revue déterministe (faits de niveau fichier) : deux revues du même diff donnent le même résultat.

## Limites V0

- Un profil par revue (`--profile`, défaut `default`) ; l’état est par projet et par profil, pas partagé.
- Le brouillon exporté remplace le contenu précédent seulement sous un nouveau nom (`--out`) : l’historique est géré par le projet, pas par Tomoe.
- La revue porte sur les changements non commités des fichiers suivis (`git diff HEAD`) ; les fichiers non suivis ne sont pas envoyés au moteur.
- La mémoire durable, le navigateur authentifié et la publication automatique sont hors périmètre (plan V0).
