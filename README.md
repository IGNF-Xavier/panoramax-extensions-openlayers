# Itinéraire immersif avec Panoramax

Widget `RouteImmersive` pour les extensions OpenLayers de la Géoplateforme,
[geopf-extensions-openlayers](https://github.com/IGNF/geopf-extensions-openlayers) (IGNF) : parcourir en photos de rue
[Panoramax](https://panoramax.fr) un itinéraire calculé par le widget `Route`, comme une vidéo,
et l'exporter.

Extension non officielle.

![La vue immersive : photo de rue, flèche de direction, mini-carte et barre de lecture avec les repères de virage](https://ignf-xavier.github.io/panoramax-extensions-openlayers/assets/img/vue-immersive.jpg)

- Documentation : https://ignf-xavier.github.io/panoramax-extensions-openlayers/
- Intégrer dans son site : https://ignf-xavier.github.io/panoramax-extensions-openlayers/integration.html
- User stories : https://ignf-xavier.github.io/panoramax-extensions-openlayers/user-stories.html
- Choix de conception : https://ignf-xavier.github.io/panoramax-extensions-openlayers/conception.html
- Démo Classic : https://ignf-xavier.github.io/panoramax-extensions-openlayers/demo-classic.html
- Démo DSFR : https://ignf-xavier.github.io/panoramax-extensions-openlayers/demo-dsfr.html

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
