/**
 * @module Guidance
 * @description Guidage dessiné sur la vue : trajet à venir sur la chaussée et annonce des virages.
 * @private
 */
import { bearing } from "./PhotoSelection";

const CAMERA_HEIGHT = 2.2; // hauteur supposée de la prise de vue (m)
const NEAR = 5; // début de la flèche (m)
const FAR = 30; // fin de la flèche (m)

// icônes de virage, sur une grille de 24 : un trait coudé et sa pointe
const TURN_ICONS = {
    droite : "M7 21v-9a4 4 0 0 1 4-4h8M15 4l4 4-4 4",
    gauche : "M17 21v-9a4 4 0 0 0-4-4H5M9 4L5 8l4 4"
};

const rad = (degrees) => degrees * Math.PI / 180;

/**
 * Trajet à venir vu depuis la position courante.
 * @param {Array} points - points de l'itinéraire {at, coord, heading}
 * @param {Object} origin - position courante {coord, heading}
 * @param {Number} at - distance parcourue (m)
 * @returns {Array} [x vers la droite, z vers l'avant] en mètres
 */
const pathAhead = (points, origin, at) => {
    const k = Math.cos(rad(origin.coord[1]));
    const sin = Math.sin(rad(origin.heading));
    const cos = Math.cos(rad(origin.heading));
    const path = [];
    for (const point of points) {
        if (point.at < at + NEAR) {
            continue;
        }
        const east = (point.coord[0] - origin.coord[0]) * 111320 * k;
        const north = (point.coord[1] - origin.coord[1]) * 110540;
        const z = east * sin + north * cos;
        // on s'arrête si le trajet repart vers l'arrière
        if (point.at > at + FAR || z < 2) {
            break;
        }
        path.push([east * cos - north * sin, z]);
    }
    return path;
};

/**
 * Prochain virage marqué.
 * @param {Array} points - points de l'itinéraire
 * @param {Number} at - distance parcourue (m)
 * @param {Number} [horizon] - distance d'annonce (m)
 * @returns {Object|null} {side : "gauche" ou "droite", distance}
 */
const nextTurn = (points, at, horizon = 80) => {
    for (let i = 2; i < points.length - 2; i++) {
        const distance = points[i].at - at;
        if (distance < 0 || distance > horizon) {
            continue;
        }
        const before = bearing(points[i - 2].coord, points[i].coord);
        const after = bearing(points[i].coord, points[i + 2].coord);
        const change = (after - before + 540) % 360 - 180;
        if (Math.abs(change) >= 50) {
            return { side : change > 0 ? "droite" : "gauche", distance : distance };
        }
    }
    return null;
};

/**
 * Tous les changements de direction marqués du trajet.
 * @param {Array} points - points de l'itinéraire
 * @returns {Array} {side : "gauche" ou "droite", at : distance depuis le départ}
 */
const allTurns = (points) => {
    const turns = [];
    let at = 0;
    for (;;) {
        const turn = nextTurn(points, at, Infinity);
        if (!turn) {
            return turns;
        }
        const where = at + turn.distance;
        turns.push({ side : turn.side, at : where });
        // un même virage s'étale sur plusieurs points : on repart après lui
        at = where + 25;
    }
};

/**
 * Dessine la flèche de cheminement et l'annonce de virage.
 * @param {CanvasRenderingContext2D} context - canevas de la vue
 * @param {Array} path - résultat de pathAhead()
 * @param {Object|null} turn - résultat de nextTurn()
 */
const drawGuidance = (context, path, turn) => {
    const { width, height } = context.canvas;
    // champ horizontal de 90° : la focale vaut la demi-largeur
    const focal = width / 2;
    const project = ([x, z]) => [width / 2 + focal * x / z, height / 2 + focal * CAMERA_HEIGHT / z];

    if (path.length) {
        // direction du trajet : premier point à 10 m ou plus, à défaut le dernier
        const [tx, tz] = path.find(([x, z]) => Math.hypot(x, z) >= 10) || path[path.length - 1];
        const length = Math.hypot(tx, tz) || 1;
        const ahead = [tx / length, tz / length];
        // une grande flèche posée sur la chaussée, dans le bas de l'image
        const distance = focal * CAMERA_HEIGHT / (height * 0.36);
        // point de la flèche : "along" vers l'avant, "across" vers la droite
        const at = (along, across) => {
            const x = ahead[0] * along + ahead[1] * across;
            const z = distance + ahead[1] * along - ahead[0] * across;
            return project([x, Math.max(1, z)]);
        };
        context.beginPath();
        [at(0.8, 0), at(-0.1, 0.85), at(-0.6, 0.85), at(0.15, 0), at(-0.6, -0.85), at(-0.1, -0.85)].forEach(([sx, sy], k) => {
            k ? context.lineTo(sx, sy) : context.moveTo(sx, sy);
        });
        context.closePath();
        context.fillStyle = "rgba(0, 0, 145, 0.8)";
        context.strokeStyle = "#fff";
        context.lineWidth = Math.max(2, width / 320);
        context.lineJoin = "round";
        context.fill();
        context.stroke();
    }

    if (turn) {
        const text = `À ${turn.side} dans ${Math.max(10, Math.round(turn.distance / 10) * 10)} m`;
        const unit = Math.min(20, Math.max(12, Math.round(height / 48)));
        context.font = `600 ${unit}px sans-serif`;
        context.textAlign = "left";
        const icon = unit * 1.5;
        const gap = unit * 0.5;
        const box = icon + gap + context.measureText(text).width + unit * 1.6;
        const left = (width - box) / 2;
        context.fillStyle = "rgba(0, 0, 145, 0.9)";
        context.beginPath();
        context.roundRect(left, height - unit * 3.2, box, unit * 2.4, unit * 1.2);
        context.fill();
        context.fillStyle = "#fff";
        context.fillText(text, left + unit * 0.8 + icon + gap, height - unit * 1.65);
        context.save();
        context.translate(left + unit * 0.8, height - unit * 2 - icon / 2);
        context.scale(icon / 24, icon / 24);
        context.strokeStyle = "#fff";
        context.lineWidth = 2.75;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.stroke(new Path2D(TURN_ICONS[turn.side]));
        context.restore();
    }
};

export { pathAhead, nextTurn, allTurns, drawGuidance };
