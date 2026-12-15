# Plan de la V0 de Tomoe

## Parcours utilisateur

Depuis un compte sans configuration préexistante, installer Tomoe, créer un profil, choisir un fournisseur et un modèle, puis ouvrir un projet fictif. Demander une synthèse des changements et obtenir un résultat vérifiable. Une demande explicite permet ensuite d'enregistrer un brouillon dans le projet.

La première version livre une distribution OpenCode, un installateur et des exemples fictifs. La prise en charge d'un autre moteur, la mémoire durable, le navigateur authentifié, la publication automatique, les services métier et les plugins communautaires feront l'objet de décisions ultérieures.

## Architecture proposée

- **Distribution** — instructions génériques, schéma versionné, modèles de configuration, scénarios et tests fictifs. Historique Git propre au projet.
- **Installation** — profil local par installation et état distinct par projet. Le profil référence les secrets fournis par l'environnement ou un gestionnaire de secrets. Le profil configure le fournisseur, le modèle, les chemins, la langue et les capacités. Les profils et l'état vivent hors du clone et des projets.
- **Exécution** — OpenCode reçoit une configuration générée pour la session. Les capacités installées sont explicites. Contrôler leur portée au niveau de l'environnement d'exécution, y compris les outils natifs. Valider ces garanties avant de choisir une méthode d'isolation et d'annoncer les plateformes prises en charge.
- **Données** — aucun contenu de session ajouté automatiquement aux dépôts. Une action explicite permet d'écrire un livrable à un emplacement autorisé. Documenter ce que le fournisseur reçoit, ainsi que les emplacements, la rétention et la suppression des données locales.
- **Distribution des versions** — exemples jamais alimentés par une installation réelle. Construire depuis un checkout propre et vérifier les fichiers effectivement livrés. Rendre explicites les droits et la provenance des dépendances, textes et visuels.

## Ordre des travaux

| Étape | Ticket | Résultat |
| --- | --- | --- |
| 1 | TOM-01 | Choisir les usages V0 et valider ce qu'OpenCode permet d'isoler |
| 2 | TOM-02 | Définir le profil, le choix du modèle et les secrets |
| 3 | TOM-03 | Installer, mettre à jour et désinstaller de façon reproductible |
| 4 | TOM-04 | Isoler l'exécution, les données et les permissions |
| 5 | TOM-05 | Livrer le parcours de revue locale sur un projet fictif |
| 6 | TOM-06 | Vérifier l'installation et l'isolation de bout en bout |
| 7 | TOM-07 | Préparer une version distribuable et sa documentation |

TOM-02 et TOM-04 peuvent avancer en parallèle après TOM-01. TOM-03 dépend de TOM-02. TOM-05 dépend de TOM-03 et TOM-04. TOM-06 valide TOM-05. TOM-07 s'appuie sur TOM-06.

## Critères de sortie

- Deux installations propres démarrent avec des profils différents. Le test automatisé utilise un fournisseur fictif. Un essai séparé confirme au moins un fournisseur réel pris en charge.
- Une donnée témoin du projet A reste inaccessible depuis le projet B et absente des fichiers suivis, des journaux de CI et de l'archive. Son éventuelle transmission au modèle configuré obéit aux règles documentées.
- Les tests couvrent les liens symboliques, les chemins hors projet, les variables de secrets, les connecteurs désactivés et les tentatives de publication externe. Les capacités capables de contourner les limites restent désactivées tant que leur confinement n'est pas démontré.
- Installation et mise à jour fonctionnent après interruption. La désinstallation traite séparément les fichiers gérés par Tomoe et les données que l'utilisateur souhaite conserver.
- Les contributions et les versions passent des vérifications sur l'arborescence, les commits et les artefacts. Les textes publics sont revus avant envoi. La première version reste soumise à une revue humaine.
