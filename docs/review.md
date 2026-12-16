# Parcours de revue locale

Ce document décrit le parcours V0 : examiner les changements non commités d’un projet et enregistrer un brouillon de synthèse, sans jamais modifier le projet ni commiter.

## Vue d’ensemble

```
tomoe review --repo <projet>
  ├── admission du projet (contenu contrôlé, configs exécutables exclues)
  ├── préparation d’un espace isolé (copie + diff, HOME éphémère)
  ├── session en lecture seule, moteur épinglé par le profil
  └── enregistrement du résultat (state du projet, hors clone)

tomoe export --repo <projet> --last
  └── recopie du résultat enregistré dans deliverables_dir du profil
      (fichier non tracké, jamais commité par Tomoe)
```

Les détails d’isolation (admission, HOME éphémère, permissions) sont décrits dans [isolation.md](isolation.md).

## Sessions

Chaque revue réussie est enregistrée dans `~/.tomoe/state/projects/<clé-projet>/sessions/<identifiant>/` :

| Contenu | Rôle |
| --- | --- |
| `output/review.md` | Le résultat de la revue |
| `control/review-meta.json` | Métadonnées (projet, profil, instruction, horodatage) |
| `control/admission.json` | La décision d’admission du projet |
| `control/profile.json` | Le profil réécrit pour la session |

La clé projet est `nom-empreinte` : le nom du dossier plus l’empreinte SHA-256 du **chemin canonique** (les liens symboliques et les chemins relatifs désignent le même projet). Les sessions d’un projet ne sont jamais visibles depuis un autre projet.

L’espace de travail (copie du projet) est purgé après une revue réussie ; il est conservé en cas d’échec, pour le diagnostic.

## Instruction de revue

Sans `--prompt`, Tomoe utilise l’instruction générique de la distribution (`scripts/review-instruction.md`) : synthèse factuelle des changements, distinction constats/hypothèses, recommandations proportionnées, lecture seule. Un `--prompt` explicite la remplace et est enregistré dans les métadonnées.

## Export du brouillon

`tomoe export --repo <projet> [--session <id> | --last] [--out <nom>]` recopie le résultat **déjà enregistré** — aucun nouveau tour de moteur. Contraintes :

- la destination est confinée au projet d’origine (`deliverables_dir` du profil de la session, résolu et vérifié) ;
- un livrable existant n’est jamais écrasé silencieusement ;
- le brouillon est un fichier non tracké : Tomoe n’exécute aucun `git add`, `git commit` ou `git push`.

## Scénario fictif

`examples/fictive-project/` contient un scénario reproductible : un gestionnaire de tâches (baseline commitée) et un patch appliqué sans commit. La référence d’évaluation est dans `expected-review.md`.

```bash
node examples/fictive-project/setup.mjs            # imprime le chemin du projet généré
~/.tomoe/bin/tomoe review --repo <chemin-généré>
~/.tomoe/bin/tomoe export --repo <chemin-généré> --last
```

Avec l’adaptateur `fictive`, le moteur produit une revue déterministe (faits de niveau fichier, sans appel réseau) : deux revues du même diff donnent le même résultat.

## Limites V0

- Un seul profil actif par revue (`--profile`, défaut `default`) ; l’état est par projet, pas partagé.
- Le brouillon exporté remplace le contenu précédent seulement sous un nouveau nom (`--out`) : l’historique est géré par le projet, pas par Tomoe.
- La revue porte sur les changements non commités des fichiers suivis (`git diff HEAD`) ; les fichiers non suivis ne sont pas envoyés au moteur.
- La mémoire durable, le navigateur authentifié et la publication automatique sont hors périmètre (plan V0).
