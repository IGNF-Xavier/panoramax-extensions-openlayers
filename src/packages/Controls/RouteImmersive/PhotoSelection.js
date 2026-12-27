/**
 * @module PhotoSelection
 * @description Choix des photos Panoramax le long d'un itinéraire. Sans dépendance au DOM ni à OpenLayers.
 * @private
 */

const STEP = 10; // un point d'itinéraire tous les 10 m
const MAX_DIST = 18; // écart maximal d'une photo à l'itinéraire (m)
const MAX_ANGLE = 45; // photo classique : écart de visée toléré (°)
const GAP_COST = 30; // coût d'un point sans photo : les préférences ne créent pas de trous
const NIGHT_COST = 5; // prise de vue de nuit
const DOUBT_COST = 10; // orientation de la photo douteuse
const YEAR_COST = 0.6; // par année d'ancienneté, jusqu'à 8
// circulation à droite : surcoût d'un passage à contresens ou sur la voie de gauche
const SIDE_COSTS = {
    car : { wrongWay : 8, leftSide : 2 },
    pedestrian : { wrongWay : 8, leftSide : 0 }
};

const rad = (degrees) => degrees * Math.PI / 180;

/** Projection plane locale en mètres, suffisante à l'échelle d'un trajet. */
const projector = (latitude) => {
    const kx = 111320 * Math.cos(rad(latitude));
    return ([lon, lat]) => [lon * kx, lat * 110540];
};

const bearing = (a, b) => {
    const k = Math.cos(rad((a[1] + b[1]) / 2));
    return (Math.atan2((b[0] - a[0]) * k, b[1] - a[1]) * 180 / Math.PI + 360) % 360;
};

const angleBetween = (a, b) => Math.abs((a - b + 540) % 360 - 180);

/**
 * La prise de vue a-t-elle été faite de nuit ? D'après la hauteur du soleil à cet instant et à cet endroit.
 * @param {Object} photo - {time, coord}
 * @returns {Boolean} soleil à moins de 3° sur l'horizon
 */
const isNight = ({ time, coord : [lon, lat] }) => {
    const date = new Date(time);
    const day = (time - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000;
    const declination = rad(-23.44) * Math.cos(2 * Math.PI * (day + 10) / 365);
    const hour = date.getUTCHours() + date.getUTCMinutes() / 60 + lon / 15;
    const sine = Math.sin(rad(lat)) * Math.sin(declination) +
        Math.cos(rad(lat)) * Math.cos(declination) * Math.cos(rad(15 * (hour - 12)));
    return sine < Math.sin(rad(3));
};

/** Écart de saison entre deux dates : 0 (même époque de l'année) à 1 (six mois). */
const seasonGap = (a, b) => {
    const days = Math.abs(a - b) / 86400000 % 365.25;
    return Math.min(days, 365.25 - days) / 182.6;
};

/**
 * Ligne complète d'un résultat d'itinéraire. Selon la ressource, la géométrie est globale
 * (routeGeometry) ou répartie entre les instructions.
 * @param {Object} results - résultats du widget Route
 * @returns {Array} coordonnées [lon, lat], vide si aucune géométrie
 */
const lineOf = (results) => {
    if (!results) {
        return [];
    }
    if (results.routeGeometry) {
        return results.routeGeometry.coordinates;
    }
    const line = [];
    // le widget Route fusionne les instructions qui se répètent en ajoutant leurs coordonnées à la
    // première, mais laisse les suivantes dans la liste : déjà parcourues, on les saute
    let previous = "";
    (results.routeInstructions || []).forEach((instruction) => {
        const coordinates = (instruction.geometry && instruction.geometry.coordinates) || [];
        const path = `;${coordinates.join(";")};`;
        if (coordinates.length > 1 && previous.includes(path)) {
            return;
        }
        previous = path;
        coordinates.forEach((coordinate) => {
            const last = line[line.length - 1];
            // les tronçons se raccordent : on ne répète pas le point commun
            if (!last || last[0] !== coordinate[0] || last[1] !== coordinate[1]) {
                line.push(coordinate);
            }
        });
    });
    return line;
};

/**
 * Points régulièrement espacés sur la ligne.
 * @param {Array} line - coordonnées [lon, lat]
 * @param {Number} [step] - espacement en mètres
 * @returns {Array} points {at, coord, heading}
 */
const sample = (line, step = STEP) => {
    const xy = projector(line[0][1]);
    const cumul = [0];
    for (let i = 1; i < line.length; i++) {
        const a = xy(line[i - 1]);
        const b = xy(line[i]);
        cumul.push(cumul[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    const total = cumul[cumul.length - 1];
    let segment = 1;
    const at = (distance) => {
        while (segment > 1 && cumul[segment - 1] > distance) {
            segment--;
        }
        while (segment < line.length - 1 && cumul[segment] < distance) {
            segment++;
        }
        const length = cumul[segment] - cumul[segment - 1] || 1;
        const t = Math.min(1, Math.max(0, (distance - cumul[segment - 1]) / length));
        return [
            line[segment - 1][0] + t * (line[segment][0] - line[segment - 1][0]),
            line[segment - 1][1] + t * (line[segment][1] - line[segment - 1][1])
        ];
    };
    const points = [];
    for (let distance = 0; distance <= total; distance += step) {
        // cap lissé : on regarde 15 m de part et d'autre
        const heading = bearing(at(Math.max(0, distance - 15)), at(Math.min(total, distance + 15)));
        points.push({ at : distance, coord : at(distance), heading : heading });
    }
    return points;
};

/**
 * Sens de déplacement à chaque photo, déduit de l'ordre de prise de vue
 * (le cap d'une photo 360° ne dit pas dans quel sens on roulait).
 * @param {Array} photos - photos {id, sequence, coord, time}
 * @returns {Map} id de photo -> cap en degrés, absent si indéterminable
 */
const travelHeadings = (photos) => {
    const sequences = new Map();
    photos.forEach((photo) => {
        if (!sequences.has(photo.sequence)) {
            sequences.set(photo.sequence, []);
        }
        sequences.get(photo.sequence).push(photo);
    });
    const headings = new Map();
    sequences.forEach((list) => {
        list.sort((a, b) => a.time - b.time);
        const xy = projector(list[0].coord[1]);
        list.forEach((photo, i) => {
            const near = (other) => other && Math.abs(other.time - photo.time) <= 60000 ? other : photo;
            const from = near(list[i - 2] || list[i - 1]);
            const to = near(list[i + 2] || list[i + 1]);
            const a = xy(from.coord);
            const b = xy(to.coord);
            // à l'arrêt, le bruit GPS ne donne aucun sens
            if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 2) {
                headings.set(photo.id, bearing(from.coord, to.coord));
            }
        });
    });
    return headings;
};

/**
 * Cap de chaque séquence douteux : Panoramax donne 0° quand l'appareil n'a enregistré aucune orientation,
 * et certains caps ne suivent pas du tout le sens de marche.
 * @param {Array} photos - photos {id, sequence, heading}
 * @param {Map} travel - résultat de travelHeadings()
 * @returns {Object} {missing : séquences sans cap, erratic : séquences au cap incohérent}
 */
const doubtfulSequences = (photos, travel) => {
    const sequences = new Map();
    photos.forEach((photo) => {
        if (!sequences.has(photo.sequence)) {
            sequences.set(photo.sequence, []);
        }
        sequences.get(photo.sequence).push(photo);
    });
    const missing = new Set();
    const erratic = new Set();
    sequences.forEach((list, sequence) => {
        if (list.every((photo) => !photo.heading)) {
            missing.add(sequence);
            return;
        }
        // l'écart entre le cap et le sens de marche doit rester à peu près constant
        const gaps = list.filter((photo) => travel.has(photo.id)).map((photo) => rad(photo.heading - travel.get(photo.id)));
        if (gaps.length >= 6) {
            const x = gaps.reduce((sum, gap) => sum + Math.cos(gap), 0);
            const y = gaps.reduce((sum, gap) => sum + Math.sin(gap), 0);
            if (Math.hypot(x, y) / gaps.length < 0.5) {
                erratic.add(sequence);
            }
        }
    });
    return { missing : missing, erratic : erratic };
};

/**
 * Pour chaque point, la meilleure photo de chaque séquence.
 * @param {Array} points - résultat de sample()
 * @param {Array} photos - photos {id, sequence, coord, heading, time, is360}
 * @param {String} [profile] - "car" ou "pedestrian"
 * @param {Number} [now] - date de référence (ms)
 * @returns {Array} candidats par point
 */
const candidates = (points, photos, profile = "pedestrian", now = Date.now()) => {
    if (!points.length) {
        return [];
    }
    const xy = projector(points[0].coord[1]);
    const travel = travelHeadings(photos);
    const { missing, erratic } = doubtfulSequences(photos, travel);
    // sans cap enregistré, on suppose la caméra tournée dans le sens de la marche ; sans ce sens, on écarte
    photos = photos.filter((photo) => !missing.has(photo.sequence) || travel.has(photo.id))
        .map((photo) => missing.has(photo.sequence) ? Object.assign({}, photo, { heading : travel.get(photo.id) }) : photo);
    // index spatial par cases, pour les longs trajets
    const cells = new Map();
    photos.forEach((photo) => {
        const pos = xy(photo.coord);
        const key = `${Math.floor(pos[0] / MAX_DIST)}:${Math.floor(pos[1] / MAX_DIST)}`;
        if (!cells.has(key)) {
            cells.set(key, []);
        }
        cells.get(key).push({ photo : photo, pos : pos });
    });
    const sides = profile === "car" ? SIDE_COSTS.car : SIDE_COSTS.pedestrian;

    return points.map((point) => {
        const center = xy(point.coord);
        const column = Math.floor(center[0] / MAX_DIST);
        const row = Math.floor(center[1] / MAX_DIST);
        const around = [];
        for (let i = column - 1; i <= column + 1; i++) {
            for (let j = row - 1; j <= row + 1; j++) {
                around.push(...(cells.get(`${i}:${j}`) || []));
            }
        }
        const best = new Map();
        // vecteur unitaire du sens de marche (est, nord)
        const ahead = [Math.sin(rad(point.heading)), Math.cos(rad(point.heading))];
        around.forEach(({ photo, pos }) => {
            const distance = Math.hypot(pos[0] - center[0], pos[1] - center[1]);
            if (distance > MAX_DIST) {
                return;
            }
            if (!photo.is360 && angleBetween(photo.heading, point.heading) > MAX_ANGLE) {
                return;
            }
            const years = Math.max(0, (now - photo.time) / 31557600000);
            const wrongWay = travel.has(photo.id) && angleBetween(travel.get(photo.id), point.heading) > 90;
            // positif à droite de l'axe ; marge de 1 m pour l'imprécision GPS
            const offset = (pos[0] - center[0]) * ahead[1] - (pos[1] - center[1]) * ahead[0];
            const night = isNight(photo);
            const cost = distance / 5 + Math.min(years, 8) * YEAR_COST + (photo.is360 ? 0 : 4) + (night ? NIGHT_COST : 0) +
                // un cap incohérent montrerait un mur ou le bas-côté
                (erratic.has(photo.sequence) ? DOUBT_COST : 0) + (missing.has(photo.sequence) ? DOUBT_COST / 2 : 0) +
                (wrongWay ? sides.wrongWay : 0) + (offset < -1 ? sides.leftSide : 0);
            const known = best.get(photo.sequence);
            if (!known || cost < known.cost) {
                best.set(photo.sequence, { photo : photo, cost : cost, night : night });
            }
        });
        return [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, 25);
    });
};

const transition = (a, b) => {
    if (!a || !b) {
        return a === b ? 0 : 3;
    }
    if (a.photo.sequence !== b.photo.sequence) {
        // changer de séquence coûte davantage si la saison ou la lumière changent aussi
        return 9 + 4 * seasonGap(a.photo.time, b.photo.time) + (a.night !== b.night ? 4 : 0);
    }
    // même séquence mais passage différent (aller-retour, boucle)
    return Math.abs(a.photo.time - b.photo.time) > 60000 ? 6 : 0;
};

/**
 * Programmation dynamique : suite de photos la moins coûteuse sur tout le trajet.
 * @param {Array} points - résultat de sample()
 * @param {Array} list - résultat de candidates()
 * @returns {Array} images {photo (ou null), point}
 */
const choose = (points, list) => {
    if (!points.length) {
        return [];
    }
    const layers = list.map((states) => [...states, null]);
    const own = (state) => state ? state.cost : GAP_COST;
    let total = layers[0].map(own);
    const back = [];
    for (let i = 1; i < layers.length; i++) {
        const from = [];
        total = layers[i].map((state, j) => {
            let min = Infinity;
            layers[i - 1].forEach((previous, k) => {
                const value = total[k] + transition(previous, state);
                if (value < min) {
                    min = value;
                    from[j] = k;
                }
            });
            return min + own(state);
        });
        back.push(from);
    }
    let j = total.indexOf(Math.min(...total));
    const path = [];
    for (let i = layers.length - 1; i >= 0; i--) {
        path.unshift(layers[i][j]);
        if (i) {
            j = back[i - 1][j];
        }
    }
    const frames = [];
    path.forEach((state, i) => {
        const photo = state ? state.photo : null;
        const last = frames[frames.length - 1];
        if (last && (last.photo && last.photo.id) === (photo && photo.id)) {
            return;
        }
        frames.push({ photo : photo, point : points[i] });
    });
    return frames;
};

/**
 * Écarte les photos à éviter (serveur saturé) partout où une autre couvre le même point.
 * @param {Array} list - résultat de candidates()
 * @param {Function} avoided - (photo) => vrai si la photo est à éviter
 * @returns {Array} candidats par point
 */
const avoid = (list, avoided) => list.map((states) => {
    const others = states.filter((state) => !avoided(state.photo));
    return others.length ? others : states;
});

export { avoid, STEP, isNight, lineOf, sample, travelHeadings, doubtfulSequences, candidates, choose, bearing, angleBetween };
