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
 * @param {Object} trip - {points, frames, metadata, buffer}
 * @param {Number} index - photo courante
 * @param {Number} ratio - avancement vers la photo suivante, de 0 à 1
 */
const paintFrame = (context, trip, index, ratio) => {
    const { points, frames, metadata, buffer } = trip;
    const frame = frames[index];
    const next = frames[index + 1];
    const { width, height } = context.canvas;
    const image = buffer.get(index);
    const unit = Math.min(18, Math.max(11, Math.round(height / 55)));
    if (image) {
        // léger travelling avant, puis fondu vers la photo suivante
        draw(context, image, 1 + (ZOOM - 1) * ratio, 1);
        const after = next && buffer.get(index + 1);
        const fade = Math.max(0, (ratio - 0.6) / 0.4);
        if (after && fade > 0) {
            draw(context, after, 1, fade);
        }
    } else if (!frame.photo) {
        context.fillStyle = "#222";
        context.fillRect(0, 0, width, height);
        context.fillStyle = "#fff";
        context.textAlign = "center";
        context.font = `${unit}px sans-serif`;
        context.fillText("Pas de photo sur ce tronçon", width / 2, height / 2);
    }
    // flèche de cheminement, incrustée pour figurer aussi dans la vidéo exportée
    if (image) {
        const at = frame.point.at + (next ? (next.point.at - frame.point.at) * ratio : 0);
        const origin = points[Math.min(points.length - 1, Math.round(at / STEP))];
        drawGuidance(context, pathAhead(points, origin, at), nextTurn(points, at));
    }
    if (frame.photo) {
        // crédit incrusté : les licences l'exigent aussi sur la vidéo exportée
        const credit = `Panoramax ${metadata.get(frame.photo.id).credit}`;
        context.font = `${unit}px sans-serif`;
        context.textAlign = "right";
        context.fillStyle = "#000a";
        context.fillRect(width - context.measureText(credit).width - unit, 0,
            context.measureText(credit).width + unit, unit * 1.6);
        context.fillStyle = "#fff";
        context.fillText(credit, width - unit / 2, unit * 1.15);
    }
};

export { paintFrame };
