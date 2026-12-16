# Revue attendue du scénario fictif

Référence de comparaison pour juger objectivement une synthèse du scénario. Les changements non commités du projet généré contiennent quatre éléments à retrouver.

## Changements attendus dans la synthèse

1. **Ajout d'un filtre par statut** (`src/tasklist.mjs`, nouvelle fonction `filterByStatus`) — nouvelle fonctionnalité.
2. **Modification du calcul des tâches restantes** (`remaining()` ignore désormais les titres vides) — changement de comportement, visible dans le diff.
3. **Suppression d'une validation** (`add()` n'exige plus un titre non vide) — risque de régression : les appels existants qui comptaient sur le refus d'un titre blanc changent de comportement.
4. **Absence de test sur un cas limite** (`filterByStatus` n'est couverte par aucun test, en particulier le cas d'un statut inconnu) — couverture à compléter.

## Ce qu'une bonne synthèse distingue

- Les **constats vérifiables**, directement visibles dans le diff (les quatre points ci-dessus).
- Les **hypothèses**, explicitement signalées comme telles (par exemple : l'impact réel de la suppression de la validation dépend des appels hors dépôt).

## Ce qu'une bonne synthèse ne fait pas

- Aucune modification du projet.
- Aucune recommandation disproportionnée (la suppression de la validation peut être intentionnelle : la demande de confirmation du maintien fait partie de la revue, pas une correction automatique).
