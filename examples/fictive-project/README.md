# Projet fictif de démonstration

Ce dossier contient les ressources reproductibles du scénario de revue locale : un petit gestionnaire de tâches générique (baseline commitée) et un patch de changements fictifs appliqué **sans commit**.

## Générer le projet

```bash
node examples/fictive-project/setup.mjs
# ou, à un emplacement choisi :
node examples/fictive-project/setup.mjs --out ./demo-fictive
```

Le script crée un dépôt Git indépendant **hors du clone**, commite la baseline avec une identité fictive, puis applique `changes.patch` sans le committer : le projet est prêt pour une revue (`git diff` non vide). Il imprime le chemin du projet généré.

## Contenu

| Fichier | Rôle |
| --- | --- |
| `baseline/src/tasklist.mjs` | Gestionnaire de tâches minimal (baseline commitée) |
| `baseline/tests/tasklist.test.mjs` | Tests de la baseline |
| `changes.patch` | Les changements fictifs appliqués sans commit |
| `expected-review.md` | Synthèse de référence pour comparer objectivement une revue |

Le scénario et les observations attendues sont décrits dans `expected-review.md`. Aucune donnée réelle n'est utilisée ; le projet généré n'est jamais alimenté par une installation réelle.
