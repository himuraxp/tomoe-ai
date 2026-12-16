# Contrat d'adaptateur (V0)

Un adaptateur connecte le moteur de session OpenCode à un fournisseur de modèle. La V0 opère **un seul fournisseur opérationnel**, derrière ce contrat générique. L'adaptateur `fictive` répond sans réseau et sert aux tests et à la démonstration.

## Contrat

```js
import { createAdapter } from "./adapters/fictive/index.mjs";

const adapter = createAdapter({ model: profile.provider.model });
const reply = await adapter.complete([{ role: "user", text: "…" }]);
```

- `createAdapter(config)` reçoit la partie fournisseur du profil validé (`adapter`, `model`, `base_url`) et retourne `{ id, model, complete }`.
- `complete(messages)` retourne une promesse résolue avec `{ role: "assistant", text }`.
- L'adaptateur ne lit jamais les secrets : la clé du fournisseur est injectée par l'environnement de session (`env:<REF>` du profil) et jamais écrite dans un fichier.

## Écriture d'un adaptateur

- Un répertoire par adaptateur sous `adapters/`, point d'entrée `index.mjs`, export `id` et `createAdapter`.
- En V0, l'adaptateur fictif n'a pas de réseau. Pour un adaptateur réel, le réseau est restreint à l'endpoint du fournisseur déclaré par le profil, résolu depuis l'environnement de session (`launch.runtime`, voir le [contrat de profil](../docs/profile.md)) — l'adresse `base_url` du profil reste l'adresse abstraite du contrat d'adaptateur et n'apparaît pas dans la configuration d'exécution.
- Toute extension du contrat passe par une nouvelle version du schéma de profil, jamais par un champ additionnel libre.
