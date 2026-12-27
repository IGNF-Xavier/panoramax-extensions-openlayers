/**
 * @module Guidance
 * @description Guidage dessiné sur la vue : trajet à venir sur la chaussée et annonce des virages.
 * @private
 */
import { bearing } from "./PhotoSelection";

const CAMERA_HEIGHT = 2.2; // hauteur supposée de la prise de vue (m)
const NEAR = 5; // début de la flèche (m)
const FAR = 30; // fin de la flèche (m)

// icônes de virage, sur une grille de 24 : « corner-up » de Remix Icon, comme dans le DSFR
const TURN_ICONS = {
    droite : "M5.00013 10.0003L5 19.0002H7L7.0001 12.0003L17.1719 12.0002L13.2222 15.95L14.6364 17.3642L21.0003 11.0002L14.6364 4.63623L13.2222 6.05044L17.1719 10.0002L5.00013 10.0003Z",
    gauche : "M19.0002 10.0001L19.0004 19H17.0004L17.0003 12.0001L6.82845 12L10.7782 15.9497L9.36396 17.364L3 11L9.36396 4.63599L10.7782 6.05021L6.8284 9.99996L19.0002 10.0001Z"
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
 * Dessine la flèche de cheminement, la rue parcourue dessous et, au-dessus, le virage à venir.
 * @param {CanvasRenderingContext2D} context - canevas de la vue
 * @param {Array} path - résultat de pathAhead()
 * @param {Object|null} turn - résultat de nextTurn()
 * @param {Number} [scale] - pixels du canevas par pixel affiché
 * @param {Object} [names] - {current : rue parcourue, next : rue dans laquelle on tourne}
 */
const drawGuidance = (context, path, turn, scale = 1, names = {}) => {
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
        // en portrait (téléphone), la flèche est réduite pour ne pas barrer l'image
        const size = Math.min(1, 1.1 * width / height);
        // point de la flèche : "along" vers l'avant, "across" vers la droite
        const at = (along, across) => {
            const x = (ahead[0] * along + ahead[1] * across) * size;
            const z = distance + (ahead[1] * along - ahead[0] * across) * size;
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

    const unit = Math.round(Math.max(12 * scale, Math.min(20, height / 48)));
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    const pill = (left, top, box, tall, color) => {
        context.fillStyle = color;
        context.beginPath();
        context.roundRect(left, top, box, tall, Math.min(tall / 2, unit * 1.2));
        context.fill();
        context.fillStyle = "#fff";
    };

    // la rue parcourue, sous la flèche
    if (names.current) {
        context.font = `600 ${unit}px sans-serif`;
        const box = context.measureText(names.current).width + unit * 1.6;
        // information : bleu sur blanc ; l'annonce de virage, elle, est en blanc sur bleu
        pill((width - box) / 2, height - unit * 3.4, box, unit * 1.9, "rgba(255, 255, 255, 0.95)");
        context.fillStyle = "#000091";
        context.fillText(names.current, (width - box) / 2 + unit * 0.8, height - unit * 2.1);
    }

    // le virage à venir et la rue prise, au-dessus de la flèche
    if (turn) {
        const text = `À ${turn.side} dans ${Math.max(10, Math.round(turn.distance / 10) * 10)} m`;
        const street = names.next && names.next !== names.current ? names.next : "";
        const icon = unit * 1.8;
        const gap = unit * 0.6;
        context.font = `600 ${unit}px sans-serif`;
        let widest = context.measureText(text).width;
        context.font = `700 ${Math.round(unit * 1.15)}px sans-serif`;
        widest = Math.max(widest, street ? context.measureText(street).width : 0);
        const box = icon + gap + widest + unit * 1.8;
        const tall = unit * (street ? 3.6 : 2.4);
        const left = (width - box) / 2;
        // le haut de la flèche est à environ 80 % de la hauteur
        const top = height * 0.78 - tall;
        pill(left, top, box, tall, "rgba(0, 0, 145, 0.9)");
        const start = left + unit * 0.9 + icon + gap;
        context.font = `600 ${unit}px sans-serif`;
        context.fillText(text, start, top + unit * 1.55);
        if (street) {
            context.font = `700 ${Math.round(unit * 1.15)}px sans-serif`;
            context.fillText(street, start, top + unit * 2.9);
        }
        context.save();
        context.translate(left + unit * 0.9, top + (tall - icon) / 2);
        context.scale(icon / 24, icon / 24);
        context.fillStyle = "#fff";
        context.fill(new Path2D(TURN_ICONS[turn.side]));
        context.restore();
    }
};

export { pathAhead, nextTurn, allTurns, drawGuidance };
