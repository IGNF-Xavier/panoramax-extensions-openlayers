/**
 * @module PhotoSource
 * @description Accès à l'API Panoramax : photos le long d'un itinéraire et métadonnées.
 * @private
 */
import MVT from "ol/format/MVT";
import { toLonLat } from "ol/proj";

const ZOOM = 15;
const HALF = 20037508.342789;

const tileOf = (lon, lat, zoom) => {
    const n = 2 ** zoom;
    const phi = lat * Math.PI / 180;
    return [
        Math.floor((lon + 180) / 360 * n),
        Math.floor((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2 * n)
    ];
};

/**
 * Objets des tuiles vectorielles traversées par le trajet.
 * @param {Object} source - {url(z, x, y), zoom, layer, label}
 * @param {Array} points - points de l'itinéraire
 * @param {Function} each - appelée pour chaque objet, en Web Mercator
 * @param {AbortSignal} [signal] - annulation
 * @returns {Promise} résolue quand toutes les tuiles sont lues
 */
const readTiles = async (source, points, each, signal) => {
    const { url, zoom, layer, label } = source;
    const tiles = new Map();
    points.forEach(({ coord : [lon, lat] }) => {
        [-0.0003, 0.0003].forEach((dx) => {
            [-0.0002, 0.0002].forEach((dy) => {
                const [x, y] = tileOf(lon + dx, lat + dy, zoom);
                tiles.set(`${x}/${y}`, [x, y]);
            });
        });
    });
    const format = new MVT({ layers : [layer] });
    const size = 2 * HALF / 2 ** zoom;
    const queue = [...tiles.values()];
    const worker = async () => {
        while (queue.length) {
            const [x, y] = queue.pop();
            const response = await fetch(url(zoom, x, y), { signal : signal });
            if (!response.ok) {
                throw new Error(`tuile ${label} : HTTP ${response.status}`);
            }
            const extent = [-HALF + x * size, HALF - (y + 1) * size, -HALF + (x + 1) * size, HALF - y * size];
            format.readFeatures(await response.arrayBuffer(), {
                extent : extent,
                featureProjection : "EPSG:3857"
            }).forEach(each);
        }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
};

/**
 * Photos des tuiles vectorielles traversées.
 * @param {String} endpoint - URL de l'API Panoramax
 * @param {Array} points - points de l'itinéraire
 * @param {AbortSignal} [signal] - annulation
 * @returns {Promise<Array>} photos {id, sequence, heading, time, is360, coord}
 */
const fetchPhotos = async (endpoint, points, signal) => {
    const photos = new Map();
    const source = { url : (z, x, y) => `${endpoint}/map/${z}/${x}/${y}.mvt`, zoom : ZOOM, layer : "pictures", label : "Panoramax" };
    await readTiles(source, points, (feature) => {
        const properties = feature.getProperties();
        let sequence = properties.first_sequence || properties.sequences;
        if (typeof sequence === "string" && sequence.startsWith("[")) {
            sequence = JSON.parse(sequence)[0];
        }
        photos.set(properties.id, {
            id : properties.id,
            sequence : sequence,
            heading : Number(properties.heading),
            time : Date.parse(properties.ts),
            is360 : properties.type === "equirectangular",
            coord : toLonLat(feature.getFlatCoordinates())
        });
    }, signal);
    return [...photos.values()];
};

/**
 * Adresse, assiette et auteur de chaque photo, demandés par lots.
 * @param {String} endpoint - URL de l'API Panoramax
 * @param {Array} ids - identifiants des photos
 * @param {AbortSignal} [signal] - annulation
 * @returns {Promise<Map>} id -> {url, width, tiles, pitch, roll, credit}
 */
const fetchMetadata = async (endpoint, ids, signal) => {
    const metadata = new Map();
    const batches = [];
    for (let i = 0; i < ids.length; i += 80) {
        batches.push(ids.slice(i, i + 80));
    }
    await Promise.all(batches.map(async (batch) => {
        const response = await fetch(`${endpoint}/search?limit=100&ids=${batch.join(",")}`, { signal : signal });
        if (!response.ok) {
            throw new Error(`métadonnées Panoramax : HTTP ${response.status}`);
        }
        (await response.json()).features.forEach(({ id, assets, properties, asset_templates : templates }) => {
            const orientation = properties["pers:interior_orientation"] || {};
            const dimensions = orientation.sensor_array_dimensions || [];
            // HD découpée en tuiles : on ne charge que celles que la vue montre
            const matrix = properties["tiles:tile_matrix_sets"]?.geovisio?.tileMatrix?.[0];
            const tiles = orientation.field_of_view === 360 && templates?.tiles && matrix ? {
                url : templates.tiles.href,
                cols : matrix.matrixWidth,
                rows : matrix.matrixHeight,
                width : matrix.tileWidth,
                height : matrix.tileHeight
            } : null;
            metadata.set(id, {
                tiles : tiles,
                // le 360° exige la pleine résolution ; en SD une photo classique suffit
                url : (orientation.field_of_view === 360 ? assets.hd : assets.sd).href,
                width : dimensions[0],
                pitch : properties["pers:pitch"] || 0,
                roll : properties["pers:roll"] || 0,
                credit : `© ${properties["geovisio:producer"]} · ${properties.license}`
            });
        });
    }));
    return metadata;
};

export { readTiles, fetchPhotos, fetchMetadata };
