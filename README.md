# Tomoe

Tomoe est une distribution configurable pour OpenCode. Son objectif est de fournir un agent de développement portable entre machines, projets et fournisseurs de modèles.

Le projet est en phase de conception. Le [plan de la V0](docs/plan.md) décrit le parcours visé, les tâches et les critères de publication d’une première version.

## Parcours de revue locale (V0)

Tomoe examine les changements non commités d’un projet et produit une synthèse dans un espace de travail isolé. Le brouillon n’est écrit dans le projet que sur une demande explicite, jamais commité par Tomoe.

### 1. Installer

```bash
node scripts/install.mjs --source <clone de tomoe-ai> --home ~/.tomoe
~/.tomoe/bin/tomoe --check
```

### 2. Créer un profil

Un profil décrit le fournisseur, le modèle, les chemins et les capacités. `~/.tomoe/profiles/<nom>.json` :

```bash
mkdir -p ~/.tomoe/profiles
cp examples/profiles/profile-alpha.json ~/.tomoe/profiles/default.json
```

Éditer `workdir` (le projet à examiner) et `deliverables_dir` (le dossier du projet où Tomoe a le droit d’écrire). L’adaptateur `fictive` permet de tester le parcours complet sans réseau ni clé.

### 3. Examiner et exporter

```bash
~/.tomoe/bin/tomoe review --repo ./mon-projet            # instruction générique
~/.tomoe/bin/tomoe review --repo ./mon-projet --prompt "Analyse les risques de régression"
~/.tomoe/bin/tomoe export --repo ./mon-projet --last     # écrit le brouillon dans deliverables_dir
```

`review` prépare un espace isolé, y exécute la session et enregistre le résultat ; `export` recopie le résultat enregistré dans le projet. Le détail du parcours est décrit dans [docs/review.md](docs/review.md), avec un scénario fictif reproductible (`examples/fictive-project/`).
