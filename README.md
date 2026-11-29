# Transports d'Île-de-France en mouvement — CartoKob

Site interactif (Leaflet, aucun CDN) : bus, tramways, métros, RER et trains animés d'après les **horaires prévus** (GTFS Île-de-France Mobilités).
Baseline : « Voir le territoire autrement ». Même organisation que le site accidents (index.html, js/, css/, lib/, donnees/, scripts_donnees/).

## Ouvrir
- En local : `python3 -m http.server` dans ce dossier, puis http://localhost:8000
- Publication : pousser le dossier tel quel (GitLab/GitHub Pages ou cartokob.com). Le fond IGN (data.geopf.fr) nécessite Internet.
- Paramètres d'URL utiles : `?jour=semaine|samedi|dimanche&h=8&z=14&c=48.86,2.35`

## Contenu
- `donnees/semaine` (lun. 30/11/2026), `donnees/samedi` (28/11), `donnees/dimanche` (29/11) : `fer.js` (RER, Transilien/TER, métro, tram), `bus_X_Y.js` (bus par case de 0,2° × 0,15°, chargées selon la vue dès le zoom 11), `gares.js`, `index.js`.
- Le calendrier du GTFS utilisé s'arrête au 03/12/2026 : pour une autre période, régénérer.

## Régénérer les données
1. Télécharger le GTFS IDFM et le dézipper (stops, routes, trips, stop_times, shapes, calendar, calendar_dates).
2. `pip install pandas numpy shapely`
3. `python3 scripts_donnees/prep_tc.py AAAAMMJJ donnees/semaine /chemin/gtfs`
4. Adapter la date et le libellé dans `js/app.js` (objet `DAYS` et dates de `setDay`).

## Choisir une ligne
Le bouton « Choisir une ligne » (en haut à gauche) ouvre une recherche par numéro ou nom (bus, RER, train, métro, tram) : seule la ligne choisie reste affichée, avec son tracé, ses arrêts et ses véhicules. Le fichier `lignes.js` de chaque jour alimente cette liste.

## Limites
Pas de temps réel : retards et perturbations absents. Positions interpolées entre les arrêts le long du tracé (accélération douce pour le ferré). Les courses commencées la veille après minuit ne sont pas incluses (début de nuit peu garni).

## Ligne choisie et fond de carte
- Quand une ligne est choisie, toutes les autres lignes et tous les autres véhicules restent visibles mais atténués ; la ligne choisie est épaissie, ses véhicules sont pleins avec leur pastille et ses arrêts sont nommés.
- Si les tuiles IGN ne se chargent pas (cas de la version publiée en artifact), le site bascule sur un fond vectoriel simplifié (limites communales et départementales, noms de communes) : `donnees/fond.js`.
