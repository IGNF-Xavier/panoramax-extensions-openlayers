/**
 * @module Painter
 * @description Image de la vue à un instant du trajet : photo, guidage et crédit. Sert à la lecture et à l'export.
 * @private
 */
import { STEP } from "./PhotoSelection";
import { ZOOM, draw } from "./FrameBuffer";
import { pathAhead, nextTurn, drawGuidance } from "./Guidance";

/**
 * @param {CanvasRenderingContext2D} context - canevas de destination
 * @param {Object} trip - {points, frames, metadata, buffer, names}
 * @param {Number} index - photo courante
 * @param {Number} ratio - avancement vers la photo suivante, de 0 à 1
 * @param {Object} [view] - {scale : pixels du canevas par pixel affiché, still : sans travelling ni fondu}
 */
const paintFrame = (context, trip, index, ratio, view = {}) => {
    const { points, frames, metadata, buffer } = trip;
    const frame = frames[index];
    const next = frames[index + 1];
    const { width, height } = context.canvas;
    const image = buffer.get(index);
    // sur un téléphone, le canevas est plus dense que l'écran : le texte suit
    const unit = Math.round(Math.max(11 * (view.scale || 1), Math.min(18, height / 55)));
    const motion = view.still ? 0 : ratio;
    if (image) {
        // léger travelling avant, puis fondu vers la photo suivante
        draw(context, image, 1 + (ZOOM - 1) * motion, 1);
        const after = next && buffer.get(index + 1);
        const fade = Math.max(0, (motion - 0.6) / 0.4);
        if (after && fade > 0) {
            draw(context, after, 1, fade);
        }
    } else if (!frame.photo || buffer.failed(index)) {
        context.fillStyle = "#222";
        context.fillRect(0, 0, width, height);
        context.textAlign = "center";
        context.font = `600 ${unit}px sans-serif`;
        // avertissement : orange du DSFR
        const message = frame.photo ? "Photo indisponible" : "Pas de photo sur ce tronçon";
        const box = context.measureText(message).width + unit * 2;
        context.fillStyle = "#b34000";
        context.fillRect((width - box) / 2, height / 2 - unit * 1.5, box, unit * 2.4);
        context.fillStyle = "#fff";
        context.fillText(message, width / 2, height / 2);
    }
    // flèche de cheminement et noms des voies, incrustés pour figurer aussi dans la vidéo exportée
    if (image) {
        const at = frame.point.at + (next ? (next.point.at - frame.point.at) * ratio : 0);
        const index = (distance) => Math.min(points.length - 1, Math.round(distance / STEP));
        const turn = nextTurn(points, at);
        const names = trip.names || [];
        drawGuidance(context, pathAhead(points, points[index(at)], at), turn, view.scale, {
            current : names[index(at)],
            // la rue prise se lit une trentaine de mètres après le virage
            next : turn ? names[index(at + turn.distance + 30)] : ""
        });
    }
    if (frame.photo) {
        // crédit incrusté : les licences l'exigent aussi sur la vidéo exportée
        const credit = `Panoramax ${metadata.get(frame.photo.id).credit}`;
        const small = Math.round(unit * 0.85);
        context.font = `${small}px sans-serif`;
        context.textAlign = "left";
        context.fillStyle = "#000a";
        context.fillRect(0, height - small * 1.6, context.measureText(credit).width + small, small * 1.6);
        context.fillStyle = "#fff";
        context.fillText(credit, small / 2, height - small * 0.45);
    }
};

export { paintFrame };
