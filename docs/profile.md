# Contrat de profil (TOM-02)

Le profil décrit une installation Tomoe : identité, fournisseur de modèle, dossiers autorisés et références aux secrets. Il est validé avant toute génération de configuration. Schéma : [`schemas/profile.schema.json`](../schemas/profile.schema.json) (version `1.0.0`, JSON Schema 2020-12).

## Champs

| Champ | Rôle |
| --- | --- |
| `schema_version` | Version du contrat, fixée à `1.0.0` en V0 |
| `name` | Identifiant local du profil (`a-z0-9-`) |
| `language` | Langue de l'agent, code ISO 639-1 |
| `provider` | `adapter` (contrat d'[adaptateur](../adapters/README.md)), `model`, `base_url` en HTTPS |
| `workdir` | Racine absolue du projet autorisé : seule racine de lecture et d'écriture |
| `deliverables_dir` | Chemin absolu sous `workdir` : seule destination d'écriture explicite d'un livrable |
| `capabilities` | Capacités de la V0, fermées par la politique restrictive (voir ci-dessous) |
| `secrets` | Références uniquement : `{"source": "env" \| "keyring", "ref": "NOM_DE_VARIABLE"}` |

## Politique codifiée

Les capacités d'un profil V0 ne peuvent pas être élargies : `filesystem_read: project`, `filesystem_write: explicit`, `shell: deny`, `network: provider-only`, `mcp: off`, `plugins: off`, `share: off`. Le validateur rejette toute autre valeur. Un élargissement exigera une nouvelle version du schéma et une démonstration de confinement (TOM-04, TOM-06). Cette fermeture applique la décision TOM-01 : la configuration du projet ouvert n'est pas une frontière de confiance, la politique est imposée par la distribution.

## Secrets

Un profil ne contient jamais de valeur secrète. Un secret est une référence : variable d'environnement (`source: env`) ou entrée de gestionnaire de secrets (`source: keyring`). Le validateur signale les références non résolues en citant le nom de la variable, jamais une valeur. Les erreurs de validation ne reproduisent aucune valeur du profil.

## Validation et génération

```sh
node scripts/validate-profile.mjs examples/profiles/profile-alpha.json --check-secrets
node scripts/generate-config.mjs examples/profiles/profile-alpha.json --out /tmp/tomoe-alpha-config
```

- Le générateur refuse un profil invalide ou un secret non résolu, écrit `<out>/opencode.json` et n'écrit **aucune valeur secrète** dans la configuration générée : la clé du fournisseur reste dans l'environnement de session.
- La configuration générée applique la politique restrictive : voir [isolation](../docs/isolation.md) (TOM-04) pour le détail des droits et les preuves.
- Suite de vérification : `node scripts/test-validate-profile.mjs` (deux profils valident indépendamment, fixtures invalides rejetées, valeur secrète absente de la sortie, adaptateur fictif sans réseau).

## Exemples

- [`examples/profiles/profile-alpha.json`](../examples/profiles/profile-alpha.json) — adaptateur fictif, un secret d'environnement.
- [`examples/profiles/profile-beta.json`](../examples/profiles/profile-beta.json) — adaptateur compatible OpenAI, deux secrets (environnements et trousseau).
- [`examples/profiles/invalid/`](../examples/profiles/invalid/) — champ inconnu, capacité élargie, valeur secrète en clair : les trois sont rejetés.
