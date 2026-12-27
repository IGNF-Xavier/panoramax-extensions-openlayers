/**
 * @module RouteServices
 * @description Compléments demandés à la Géoplateforme : noms des voies (tuiles) et altitudes le long du trajet.
 * @private
 */
import { toLonLat } from "ol/proj";
import { readTiles } from "./PhotoSource";
import { smoothProfile } from "./Trip";

const BDTOPO = "https://data.geopf.fr/tms/1.0.0/BDTOPO";
const ALTIMETRY = "https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevationLine.json";

/**
 * Voies nommées autour du trajet, lues dans les tuiles vectorielles BD TOPO (noms de la Base Adresse Nationale).
 * @param {Array} points - points du trajet {coord}
 * @param {AbortSignal} [signal] - annulation
 * @returns {Promise<Array>} {name, line}
 */
const fetchRoads = async (points, signal) => {
    const roads = [];
    const source = { url : (z, x, y) => `${BDTOPO}/${z}/${x}/${y}.pbf`, zoom : 16, layer : "troncon_de_route", label : "BD TOPO" };
    await readTiles(source, points, (feature) => {
        const name = feature.get("nom_voie_ban_droite") || feature.get("nom_voie_ban_gauche") ||
            feature.get("cpx_toponyme_route_nommee");
        if (!name) {
            return;
        }
        // une géométrie découpée par la tuile peut compter plusieurs morceaux
        const flat = feature.getFlatCoordinates();
        const ends = feature.getEnds() || [flat.length];
        let start = 0;
        ends.forEach((end) => {
            const line = [];
            for (let i = start; i < end; i += 2) {
                line.push(toLonLat([flat[i], flat[i + 1]]));
            }
            roads.push({ name : name, line : line });
            start = end;
        });
    }, signal);
    return roads;
};

/**
 * Profil en long du trajet.
 * @param {Array} points - points du trajet {at, coord}
 * @param {AbortSignal} [signal] - annulation
 * @returns {Promise<Object>} {heights : [{at, z}], up, down}
 */
const fetchProfile = async (points, signal) => {
    // au plus 100 sommets dans la requête, répartis sur tout le trajet
    const step = Math.max(1, Math.ceil(points.length / 100));
    const kept = points.filter((point, i) => i % step === 0 || i === points.length - 1);
    const params = new URLSearchParams({
        lon : kept.map((point) => point.coord[0].toFixed(6)).join("|"),
        lat : kept.map((point) => point.coord[1].toFixed(6)).join("|"),
        resource : "ign_rge_alti_wld",
        delimiter : "|",
        sampling : String(Math.min(200, Math.max(2, points.length)))
    });
    const response = await fetch(`${ALTIMETRY}?${params}`, { signal : signal });
    if (!response.ok) {
        throw new Error(`altimétrie : HTTP ${response.status}`);
    }
    const body = await response.json();
    let at = 0;
    const heights = body.elevations.map((point, i, list) => {
        if (i) {
            const previous = list[i - 1];
            const k = Math.cos(point.lat * Math.PI / 180);
            at += Math.hypot((point.lon - previous.lon) * 111320 * k, (point.lat - previous.lat) * 110540);
        }
        return { at : at, z : point.z };
    }).filter((point) => point.z > -1000); // -99999 : pas de donnée
    return smoothProfile(heights);
};

export { fetchRoads, fetchProfile };
