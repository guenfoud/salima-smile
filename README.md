# Salima Smile

Application de gestion de cabinet dentaire : agenda, dossiers patients et schéma dentaire, séance au fauteuil, caisse, ordonnances A5, factures CNAS / CASNOS, base des médicaments algériens et rappels WhatsApp.

## Démarrer (Windows)

| Fichier | Rôle |
| --- | --- |
| `Demarrer-Cabinet.bat` | Serveur du cabinet, réseau local uniquement (PowerShell, rien à installer) |
| `Demarrer-EnLigne.bat` | Serveur sécurisé, connexion vérifiée côté serveur (Node.js 20+) ; à utiliser pour tout accès par Internet |
| `Demarrer-WhatsApp.bat` | Service d'envoi WhatsApp automatique (Node.js 20+) |

Ne lancez pas les deux serveurs en même temps : ils utilisent les mêmes données.
`Demarrer-Cabinet.bat` ne vérifie pas les accès côté serveur : ne l'exposez jamais sur Internet.

Guides : [utilisation](LISEZ-MOI.txt), [Cloudflare](LISEZ-MOI-CLOUDFLARE.txt), [Oracle Cloud](LISEZ-MOI-ORACLE.txt).

## Données

Ce dépôt ne contient que le code. Les données restent sur le PC du cabinet et sont exclues par `.gitignore` :

- `donnees/` : dossiers patients, rendez-vous, caisse, sauvegardes
- `whatsapp-auto/session/` : clés de connexion WhatsApp
- `whatsapp-auto/envois.json`, `planning.json` : historique et messages

GitHub n'est donc **pas** une sauvegarde des données du cabinet.

## Base des médicaments

`medicaments-dz.js` est dérivé de [national-nomenclature-of-pharmaceutical-products](https://github.com/me-yasserzaouag/national-nomenclature-of-pharmaceutical-products) (nomenclature MIPH, juin 2026), licence MIT, voir [medicaments-dz.LICENSE.txt](medicaments-dz.LICENSE.txt).
