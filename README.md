# Tomoe

Tomoe est une distribution configurable pour OpenCode. Son objectif est de fournir un agent de développement portable entre machines, projets et fournisseurs de modèles.

Le projet est en phase de conception. Le [plan de la V0](docs/plan.md) décrit le parcours visé, les tâches et les critères de publication d’une première version.

## Parcours de revue locale (V0)

Tomoe examine les changements non commités d’un projet et produit une synthèse dans un espace de travail isolé. Le brouillon n’est écrit dans le projet que sur une demande explicite, jamais commité par Tomoe.

### Démarrage fictif (sans clé, sans réseau)

Ces commandes fonctionnent depuis un environnement vierge : le profil de démonstration utilise l’adaptateur fictif, qui ne lit aucune clé et n’appelle aucun service.

```bash
node scripts/install.mjs --source <clone de tomoe-ai> --home ~/.tomoe
PROJECT=$(node examples/fictive-project/setup.mjs --profile ~/.tomoe/profiles/default.json | tail -1)
~/.tomoe/bin/tomoe review --repo "$PROJECT"
~/.tomoe/bin/tomoe export --repo "$PROJECT" --last
```

`setup.mjs` génère le projet fictif hors du clone et prépare le profil `default` (chemins du projet inclus). La revue enregistre une session ; l’export écrit le brouillon dans `deliverables/` du projet. Vérifier : `git -C "$PROJECT" status --porcelain` montre `?? deliverables/` (fichier non suivi, index et HEAD inchangés).

### Utiliser un projet réel

Un profil décrit le fournisseur, le modèle, les chemins et les capacités :

```bash
mkdir -p ~/.tomoe/profiles
cp examples/profiles/profile-alpha.json ~/.tomoe/profiles/mon-projet.json
```

Éditer `workdir`, `deliverables_dir` et le bloc `provider` (adaptateur, modèle, `launch`). L’adaptateur `openai-compatible` exige un `launch.runtime` et au moins une référence de secret (`env`) ; l’adaptateur `fictive` n’exige ni l’un ni l’autre. Puis :

```bash
~/.tomoe/bin/tomoe review --repo ./mon-projet --profile mon-projet
~/.tomoe/bin/tomoe review --repo ./mon-projet --profile mon-projet --prompt "Analyse les risques de régression"
~/.tomoe/bin/tomoe export --repo ./mon-projet --last --profile mon-projet
```

Le détail du parcours est décrit dans [docs/review.md](docs/review.md), avec le scénario fictif reproductible (`examples/fictive-project/`).
