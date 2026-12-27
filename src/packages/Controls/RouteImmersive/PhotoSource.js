/**
 * @module PhotoSource
 * @description Accès à l'API Panoramax : photos le long d'un itinéraire et métadonnées.
 * @private
 */
import MVT from "ol/format/MVT";
import { toLonLat } from "ol/proj";

const ZOOM = 15;
const HALF = 20037508.342789;

const tileOf = (lon, lat) => {
    const n = 2 ** ZOOM;
    const phi = lat * Math.PI / 180;
    return [
        Math.floor((lon + 180) / 360 * n),
        Math.floor((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2 * n)
    ];
};

/**
 * Photos des tuiles vectorielles traversées.
 * @param {String} endpoint - URL de l'API Panoramax
 * @param {Array} points - points de l'itinéraire
 * @param {AbortSignal} [signal] - annulation
 * @returns {Promise<Array>} photos {id, sequence, heading, time, is360, coord}
 */
const fetchPhotos = async (endpoint, points, signal) => {
    const tiles = new Map();
    points.forEach(({ coord : [lon, lat] }) => {
        [-0.0003, 0.0003].forEach((dx) => {
            [-0.0002, 0.0002].forEach((dy) => {
                const [x, y] = tileOf(lon + dx, lat + dy);
                tiles.set(`${x}/${y}`, [x, y]);
            });
        });
    });
    const format = new MVT({ layers : ["pictures"] });
    const size = 2 * HALF / 2 ** ZOOM;
    const photos = new Map();
    const queue = [...tiles.values()];
    const worker = async () => {
        while (queue.length) {
            const [x, y] = queue.pop();
            const response = await fetch(`${endpoint}/map/${ZOOM}/${x}/${y}.mvt`, { signal : signal });
            if (!response.ok) {
                throw new Error(`tuile Panoramax : HTTP ${response.status}`);
            }
            const extent = [-HALF + x * size, HALF - (y + 1) * size, -HALF + (x + 1) * size, HALF - y * size];
            const features = format.readFeatures(await response.arrayBuffer(), {
                extent : extent,
                featureProjection : "EPSG:3857"
            });
            features.forEach((feature) => {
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
            });
        }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    return [...photos.values()];
};

/**
 * Adresse, assiette et auteur de chaque photo, demandés par lots.
 * @param {String} endpoint - URL de l'API Panoramax
 * @param {Array} ids - identifiants des photos
 * @param {AbortSignal} [signal] - annulation
 * @returns {Promise<Map>} id -> {url, width, pitch, roll, credit}
 */
const fetchMetadata = async (endpoint, ids, signal) => {
    const metadata = new Map();
    for (let i = 0; i < ids.length; i += 80) {
        const batch = ids.slice(i, i + 80);
        const response = await fetch(`${endpoint}/search?limit=100&ids=${batch.join(",")}`, { signal : signal });
        if (!response.ok) {
            throw new Error(`métadonnées Panoramax : HTTP ${response.status}`);
        }
        (await response.json()).features.forEach(({ id, assets, properties }) => {
            const orientation = properties["pers:interior_orientation"] || {};
            const dimensions = orientation.sensor_array_dimensions || [];
            metadata.set(id, {
                // le 360° exige la pleine résolution ; en SD une photo classique suffit
                url : (orientation.field_of_view === 360 ? assets.hd : assets.sd).href,
                width : dimensions[0],
                pitch : properties["pers:pitch"] || 0,
                roll : properties["pers:roll"] || 0,
                credit : `© ${properties["geovisio:producer"]} · ${properties.license}`
            });
        });
    }
    return metadata;
};

export { fetchPhotos, fetchMetadata };
