# Contrat de profil (TOM-02)

Le profil décrit une installation Tomoe : identité, fournisseur de modèle, dossiers autorisés et références aux secrets. Il est validé avant toute génération de configuration. Schéma : [`schemas/profile.schema.json`](../schemas/profile.schema.json) (version `1.0.0`, JSON Schema 2020-12).

## Champs

| Champ | Rôle |
| --- | --- |
| `schema_version` | Version du contrat, fixée à `1.0.0` en V0 |
| `name` | Identifiant local du profil (`a-z0-9-`) |
| `language` | Langue de l'agent, code ISO 639-1 |
| `provider` | `adapter` (contrat d'[adaptateur](../adapters/README.md)), `model`, `base_url` en HTTPS, `launch` (`provider_id`/`model_id`) pour les sessions réelles |
| `workdir` | Racine absolue du projet autorisé : seule racine de lecture et d'écriture |
| `deliverables_dir` | Chemin absolu **sous-répertoire strict de `workdir`** : seule destination d'écriture explicite d'un livrable |
| `capabilities` | Capacités de la V0, fermées par la politique restrictive (voir ci-dessous) |
| `secrets` | Références uniquement : `{"source": "env" \| "keyring", "ref": "NOM_DE_VARIABLE"}` |

## Politique codifiée

Les capacités d'un profil V0 ne peuvent pas être élargies : `filesystem_read: project`, `filesystem_write: explicit`, `shell: deny`, `network: provider-only`, `mcp: off`, `plugins: off`, `share: off`. Le validateur rejette toute autre valeur. Un élargissement exigera une nouvelle version du schéma et une démonstration de confinement (TOM-04, TOM-06). Cette fermeture applique la décision TOM-01 : la configuration du projet ouvert n'est pas une frontière de confiance, la politique est imposée par la distribution.

## Secrets

Un profil ne contient jamais de valeur secrète. Un secret est une référence : variable d'environnement (`source: env`) ou entrée de gestionnaire de secrets (`source: keyring`). Le générateur **refuse explicitement `keyring` en V0** (aucun accès au gestionnaire n'est implémenté : une référence déclarée n'est jamais considérée comme résolue par défaut) ; seule `env` est utilisable. Le validateur signale les références non résolues en citant le nom de la variable, jamais une valeur. La détection de fuite (`assertNoSecretValue`) compare les valeurs résolues de **8 caractères ou plus** : le seuil écarte volontairement les valeurs triviales courtes pour éviter les faux positifs (choix assumé du compromis détection/bruit, une valeur résolue plus courte n'est pas comparée). Les diagnostics (`validate-profile.mjs`, `generate-config.mjs`) ne reproduisent **aucune valeur du profil** — ni dans les messages d'erreur, ni sur stdout, ni sur stderr : seul le chemin du fichier est cité.

## Sélection du fournisseur (déterministe)

- `provider.launch` (`provider_id`/`model_id`/`runtime`) est **obligatoire** pour un profil `openai-compatible` dans les trois composants (schéma, validateur, générateur). `runtime` décrit le fournisseur exécutable par **références d'environnement uniquement** (`npm` = driver du provider, `base_url_env`/`api_key_env` = variables portant l'endpoint et la clé) : le moteur ignore silencieusement un provider non déclaré (prouvé — un `model` épinglé sans `runtime` est jeté au profit d'un modèle ambiant), la déclaration explicite rend le pinning effectif.
- `provider.model` est le nom abstrait sur le contrat d'adaptateur ; le modèle d'exécution est uniquement `launch.model_id`. La configuration générée émet `model: "<provider_id>/<model_id>"` et le bloc provider avec `{env:...}` (jamais de valeur).
- Le comportement attendu est déterministe : profils différents → modèles différents ; variable d'environnement contradictoire de configuration (`OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`) → ignorée par le [parcours public](../scripts/session.mjs) ; fournisseur indisponible ou modèle inconnu → erreur explicite, **jamais de repli silencieux** — le lanceur vérifie après chaque session que le modèle utilisé est bien le modèle épinglé et refuse la session sinon.
- `base_url` reste l'adresse abstraite du contrat d'adaptateur : elle n'apparaît pas dans la configuration d'exécution ; l'endpoint et la clé du fournisseur viennent de l'environnement de session (variables + `auth.json` de l'installation), au même titre que les secrets.

## Validation et génération

```sh
node scripts/validate-profile.mjs examples/profiles/profile-alpha.json --check-secrets
node scripts/generate-config.mjs examples/profiles/profile-alpha.json --out /tmp/tomoe-alpha-config
```

- Le générateur refuse un profil invalide, un secret `keyring` (non implémenté en V0), un secret non résolu, et n'écrit **aucune valeur secrète** dans la configuration générée : la clé du fournisseur reste dans l'environnement de session.
- `--out <dir>` (cible globale) écrit la configuration de distribution à installer dans l'environnement maîtrisé (par exemple `$HOME/.config/opencode/opencode.json`) : `share` désactivé, `mcp` vide, permissions V2 (`edit` refusé sauf livrable, `shell`/`external_directory`/`webfetch`/`execute` refusés — Code Mode est retiré tant que le confinement réseau de ses outils n'est pas démontré : deux campagnes ont observé le modèle tenter un contournement du refus `webfetch` par un `fetch` en Code Mode), `policies` bloquant plugins et MCP (`plugin.use`, `mcp.use` en refus) et `model` épinglé depuis `provider.launch` quand le profil déclare une session réelle.
- `--project` (cible projet géré) écrit le gabarit à déposer dans `<workdir>/.opencode/opencode.json` : mêmes permissions et politiques, en défense en profondeur.
- La liste `plugins: ["-*"]` n'est pas utilisée : elle rend la session inopérante (aucun agent résolu, preuves TOM-04) ; les `policies` globales ne sont pas relâchées par une déclaration contraire du projet ouvert.
- La configuration générée applique la politique restrictive : voir [isolation](../docs/isolation.md) (TOM-04) pour le détail des droits et les preuves.
- Suite de vérification : `node scripts/test-validate-profile.mjs` (deux profils valident indépendamment, fixtures invalides rejetées, valeur secrète absente de la sortie, adaptateur fictif sans réseau).

## Exemples

- [`examples/profiles/profile-alpha.json`](../examples/profiles/profile-alpha.json) — adaptateur fictif, un secret d'environnement.
- [`examples/profiles/profile-beta.json`](../examples/profiles/profile-beta.json) — adaptateur compatible OpenAI, deux secrets (environnements et trousseau) : valable pour la **validation**, mais le générateur refuse la partie trousseau en V0.
- [`examples/profiles/profile-gamma.json`](../examples/profiles/profile-gamma.json) — adaptateur compatible OpenAI avec `provider.launch` : le modèle de session est épinglé (`example/example-model-2`).
- [`examples/profiles/invalid/`](../examples/profiles/invalid/) — champ inconnu, capacité élargie, valeur secrète en clair : les trois sont rejetés.
