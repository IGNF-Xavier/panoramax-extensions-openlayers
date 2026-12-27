# Itinéraire immersif avec Panoramax

`RouteImmersive` est une extension non officielle des extensions OpenLayers de la Géoplateforme,
[geopf-extensions-openlayers](https://github.com/IGNF/geopf-extensions-openlayers) (IGNF). Une fois un itinéraire calculé par le widget `Route`,
elle permet de le parcourir en photos de rue [Panoramax](https://panoramax.fr), comme une vidéo,
pour reconnaître les lieux avant de s'y rendre.

![La vue immersive : photo de rue, flèche de direction, mini-carte et barre de lecture avec les repères de virage et le profil altimétrique](https://ignf-xavier.github.io/panoramax-extensions-openlayers/assets/img/vue-immersive-gpx.jpg)

**[Documentation, démonstrations Classic et DSFR, guide d'intégration](https://ignf-xavier.github.io/panoramax-extensions-openlayers/)**

## Fonctionnalités

**Avant de partir**

- Part du trajet couverte en photos annoncée dès le calcul, tronçons sans photo signalés sur la carte.
- Choix des prises de vue : photos récentes, de jour et cohérentes entre elles.

**Pendant la lecture**

- Lecture, pause, photo par photo, trois vitesses, avec ralentissement aux virages.
- Flèche de direction, annonce des virages et nom des voies incrustés dans l'image.
- Repères de virage, mini-carte et profil altimétrique pour se situer et se déplacer dans le trajet.
- Vue pour regarder autour de soi, avec la visionneuse 360° de Panoramax.
- Bascule entre la carte et la vue immersive sans perdre sa position.

**Partager**

- Lien vers un endroit précis du trajet.
- Téléchargement de l'itinéraire au format GPX, avec les altitudes.
- Export vidéo en arrière-plan (1280×720, MP4 ou WebM), auteurs et licences des photos incrustés.

Utilisable au clavier et sur téléphone, en thème Classic ou DSFR.

## Services utilisés

Calcul d'itinéraire, géocodage, BD TOPO (noms des voies), altimétrie et photographies aériennes de la
Géoplateforme ; photos de l'API Panoramax. Aucun serveur supplémentaire n'est nécessaire.

## Utilisation

```js
const route = new ol.control.Route({ position : "top-right", prettifyCompute : true });
map.addControl(route);

map.addControl(new ol.control.RouteImmersive({
    route : route
}));
```

## Intégration

Les sources suivent l'arborescence de geopf-extensions-openlayers (validé sur le commit `8e3e8dfb0`).
Depuis un clone de celui-ci :

```bash
cp -r ../panoramax-extensions-openlayers/src ../panoramax-extensions-openlayers/test ../panoramax-extensions-openlayers/samples-src .
git apply ../panoramax-extensions-openlayers/integration/geopf-extensions-openlayers.patch
npm install
npm run build:modules
```

## Tests

Depuis le clone intégré (avec Node 20, ajouter `NODE_OPTIONS=--experimental-detect-module`) :

```bash
node --test test/unit/packages/Controls/RouteImmersive/*.test.mjs
```

## Crédits et licence

- Base : [geopf-extensions-openlayers](https://github.com/IGNF/geopf-extensions-openlayers), © IGNF, AGPL-3.0. Les démos redistribuent des modules compilés à partir de ce projet.
- Photos : Panoramax et ses contributeurs, chacune sous sa licence.
- Services : Géoplateforme. Carte : OpenLayers. Visionneuse : `@panoramax/web-viewer`.

Ce dépôt est distribué sous licence AGPL-3.0 (voir `LICENSE`).
