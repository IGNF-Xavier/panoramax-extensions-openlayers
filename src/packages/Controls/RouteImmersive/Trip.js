/**
 * @module Trip
 * @description Calculs sur le trajet : couverture photo, ralentissement, noms de voie, lien de partage.
 * Sans dépendance au DOM ni à OpenLayers.
 * @private
 */

const SLOW = 0.45; // vitesse relative au passage d'un changement de direction

/**
 * Part du trajet disposant de photos, et tronçons qui en manquent.
 * @param {Array} frames - images {photo, point}
 * @param {Number} total - longueur du trajet (m)
 * @returns {Object} {percent, gaps : [{from, to}]} en mètres depuis le départ
 */
const coverage = (frames, total) => {
    const gaps = [];
    let missing = 0;
    frames.forEach((frame, i) => {
        if (frame.photo) {
            return;
        }
        const from = frame.point.at;
        const to = frames[i + 1] ? frames[i + 1].point.at : total;
        missing += to - from;
        const last = gaps[gaps.length - 1];
        if (last && last.to === from) {
            last.to = to;
        } else {
            gaps.push({ from : from, to : to });
        }
    });
    let percent = Math.round(100 * (1 - missing / (total || 1)));
    // on n'annonce pas 100 % s'il manque un tronçon
    if (gaps.length) {
        percent = Math.min(99, percent);
    }
    return { percent : percent, gaps : gaps };
};

/**
 * Facteur de vitesse : on ralentit à l'approche d'un changement de direction, puis on reprend.
 * @param {Array} turns - {at} résultat de allTurns()
 * @param {Number} at - distance parcourue (m)
 * @returns {Number} entre SLOW et 1
 */
const slowdown = (turns, at) => turns.reduce((factor, turn) => {
    const ahead = turn.at - at;
    // freinage de 60 à 20 m avant, reprise de 5 à 25 m après
    const near = ahead > 20 ? (60 - ahead) / 40 : ahead >= -5 ? 1 : (25 + ahead) / 20;
    return Math.min(factor, 1 - (1 - SLOW) * Math.max(0, Math.min(1, near)));
}, 1);

/**
 * Nom de la voie à chaque point du trajet, d'après les tronçons de route voisins.
 * Seuls comptent les tronçons orientés comme le trajet : aux carrefours, la rue transversale est ignorée.
 * @param {Array} points - points du trajet {coord, heading}
 * @param {Array} roads - {name, line : coordonnées [lon, lat]}
 * @returns {Array} un nom (ou chaîne vide) par point
 */
const namesAlong = (points, roads) => {
    if (!points.length) {
        return [];
    }
    const kx = 111320 * Math.cos(points[0].coord[1] * Math.PI / 180);
    const xy = ([lon, lat]) => [lon * kx, lat * 110540];
    // cases de 50 m, pour les longs trajets
    const CELL = 50;
    const cells = new Map();
    roads.forEach((road) => {
        const line = road.line.map(xy);
        for (let i = 1; i < line.length; i++) {
            const [a, b] = [line[i - 1], line[i]];
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const segment = { a : a, dx : dx, dy : dy, name : road.name,
                axis : Math.atan2(dx, dy) * 180 / Math.PI };
            for (let x = Math.floor((Math.min(a[0], b[0]) - 20) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + 20) / CELL); x++) {
                for (let y = Math.floor((Math.min(a[1], b[1]) - 20) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + 20) / CELL); y++) {
                    const key = `${x}:${y}`;
                    if (!cells.has(key)) {
                        cells.set(key, []);
                    }
                    cells.get(key).push(segment);
                }
            }
        }
    });
    const names = points.map((point) => {
        const [x, y] = xy(point.coord);
        let best = 15; // au-delà, le point n'est sur aucune voie nommée
        let name = "";
        (cells.get(`${Math.floor(x / CELL)}:${Math.floor(y / CELL)}`) || []).forEach(({ a, dx, dy, name : label, axis }) => {
            // écart d'orientation, sans tenir compte du sens
            const angle = Math.abs(((axis - point.heading) % 180 + 270) % 180 - 90);
            if (angle > 35) {
                return;
            }
            const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
            const distance = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
            if (distance < best) {
                best = distance;
                name = label;
            }
        });
        return name;
    });
    // un nom isolé sur un seul point est un artefact de carrefour
    return names.map((name, i) => i && i < names.length - 1 && names[i - 1] === names[i + 1] ? names[i - 1] : name);
};

/**
 * Profil débarrassé des creux étroits : sur un pont ou le long d'un quai, le modèle de terrain
 * donne l'altitude de l'eau. Médiane glissante sur environ 250 m, puis cumul des montées et descentes
 * en ignorant les variations de moins d'un mètre.
 * @param {Array} heights - {at, z}
 * @returns {Object} {heights, up, down}
 */
const smoothProfile = (heights) => {
    const spacing = heights.length > 1 ? heights[heights.length - 1].at / (heights.length - 1) : 1;
    const half = Math.max(1, Math.round(125 / (spacing || 1)));
    const smoothed = heights.map((point, i) => {
        // fenêtre symétrique, réduite près des extrémités
        const reach = Math.min(half, i, heights.length - 1 - i);
        const values = heights.slice(i - reach, i + reach + 1).map((other) => other.z).sort((a, b) => a - b);
        return { at : point.at, z : values[reach] };
    });
    let up = 0;
    let down = 0;
    let level = smoothed.length ? smoothed[0].z : 0;
    smoothed.forEach(({ z }) => {
        if (Math.abs(z - level) >= 1) {
            up += Math.max(0, z - level);
            down += Math.max(0, level - z);
            level = z;
        }
    });
    return { heights : smoothed, up : up, down : down };
};

/**
 * Paramètres du lien de partage, placés après le « # » : ils ne sont pas envoyés au serveur.
 * @param {String} hash - fragment actuel de l'adresse, conservé
 * @param {Object} data - {points, transport, computation, position}
 * @returns {String} nouveau fragment, sans le « # »
 */
const writeShare = (hash, data) => {
    const params = new URLSearchParams(hash.replace(/^#/, ""));
    params.set("itineraire", data.points.filter(Boolean)
        .map(([lon, lat]) => `${lon.toFixed(5)},${lat.toFixed(5)}`).join(";"));
    params.set("mode", data.transport);
    params.set("calcul", data.computation);
    params.set("position", String(Math.max(0, Math.round(data.position || 0))));
    return params.toString();
};

/**
 * @param {String} hash - fragment de l'adresse
 * @returns {Object|null} {points, transport, computation, position}, null si le lien est absent ou invalide
 */
const readShare = (hash) => {
    const params = new URLSearchParams(hash.replace(/^#/, ""));
    const points = (params.get("itineraire") || "").split(";").map((pair) => pair.split(",").map(Number));
    const valid = ([lon, lat]) => Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
    if (points.length < 2 || points.length > 7 || !points.every((point) => point.length === 2 && valid(point))) {
        return null;
    }
    return {
        points : points,
        transport : params.get("mode") === "Voiture" ? "Voiture" : "Pieton",
        computation : params.get("calcul") === "shortest" ? "shortest" : "fastest",
        position : Math.max(0, Number(params.get("position")) || 0)
    };
};

/**
 * Lieu du tracé à une distance donnée. Les images sont parfois loin les unes des autres (tronçon sans
 * photo) : aller droit de l'une à la suivante couperait à travers les îlots.
 *
 * @param {Array} points - points réguliers du tracé {at, coord}
 * @param {Number} at - distance depuis le départ (m)
 * @returns {Array} [lon, lat]
 */
const positionAt = (points, at) => {
    let low = 0;
    let high = points.length - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (points[middle].at <= at) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    const from = points[low];
    const to = points[low + 1];
    if (!to) {
        return from.coord;
    }
    const t = Math.min(1, Math.max(0, (at - from.at) / (to.at - from.at || 1)));
    return [from.coord[0] + t * (to.coord[0] - from.coord[0]), from.coord[1] + t * (to.coord[1] - from.coord[1])];
};

export { positionAt, coverage, slowdown, namesAlong, smoothProfile, writeShare, readShare };
