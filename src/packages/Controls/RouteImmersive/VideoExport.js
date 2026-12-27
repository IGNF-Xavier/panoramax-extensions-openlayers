/**
 * @module VideoExport
 * @description Enregistrement de la vidéo en arrière-plan, sur son propre canevas : la carte et la lecture restent libres.
 * @private
 */
import { createBuffer } from "./FrameBuffer";
import { paintFrame } from "./Painter";
import { slowdown } from "./Trip";

const SIZE = [1280, 720];
const START_BUFFER = 6; // images prêtes avant de (re)partir

/**
 * @param {Object} options - {points, frames, metadata, names, turns, speed, onProgress(percent, seconds, paused), onDone(blob)}
 * @returns {Object} {cancel()}
 */
function exportVideo (options) {
    const { frames, speed, onProgress, onDone } = options;
    const type = ["video/mp4;codecs=avc1", "video/webm;codecs=vp9", "video/webm"]
        .find((candidate) => window.MediaRecorder.isTypeSupported(candidate));
    const buffer = createBuffer(frames, options.metadata);
    const trip = { points : options.points, frames, metadata : options.metadata, names : options.names, buffer };
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = SIZE;
    const context = canvas.getContext("2d");
    const recorder = new window.MediaRecorder(canvas.captureStream(30),
        { mimeType : type, videoBitsPerSecond : 8000000 });
    const chunks = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);

    let current = 0;
    let ratio = 0;
    let waiting = true;
    let request = 0;
    let lastTime = performance.now();

    const progress = () => {
        const total = frames[frames.length - 1].point.at;
        const done = frames[current].point.at;
        onProgress(Math.round(100 * done / (total || 1)), Math.round((total - done) / speed), document.hidden);
    };

    const stop = (keep) => {
        cancelAnimationFrame(request);
        document.removeEventListener("visibilitychange", onVisibility);
        recorder.onstop = () => {
            buffer.close();
            if (keep) {
                onDone(new Blob(chunks, { type : recorder.mimeType }));
            }
        };
        recorder.stop();
    };

    const tick = (time) => {
        request = requestAnimationFrame(tick);
        const elapsed = Math.min(0.1, Math.max(0, (time - lastTime) / 1000));
        lastTime = time;
        if (waiting) {
            if (buffer.ready() < Math.min(START_BUFFER, frames.length - current)) {
                return;
            }
            waiting = false;
            if (recorder.state === "paused") {
                recorder.resume();
            }
        }
        const frame = frames[current];
        const next = frames[current + 1];
        const span = Math.max(10, next ? next.point.at - frame.point.at : 10);
        ratio += elapsed * speed * slowdown(options.turns, frame.point.at + span * ratio) / span;
        if (ratio >= 1) {
            if (!next) {
                stop(true);
                return;
            }
            if (next.photo && !buffer.get(current + 1) && !buffer.failed(current + 1)) {
                ratio = 1;
                waiting = true;
                recorder.pause();
                return;
            }
            current++;
            ratio = 0;
            buffer.seek(current);
            progress();
        }
        paintFrame(context, trip, current, ratio);
    };

    // le navigateur n'anime plus un onglet masqué : l'enregistrement attend son retour
    function onVisibility () {
        if (document.hidden) {
            if (recorder.state === "recording") {
                recorder.pause();
            }
        } else {
            waiting = true;
            lastTime = performance.now();
        }
        progress();
    }

    buffer.resize(SIZE);
    buffer.seek(0);
    recorder.start(1000);
    recorder.pause(); // reprise dès que les premières images sont prêtes
    document.addEventListener("visibilitychange", onVisibility);
    progress();
    request = requestAnimationFrame(tick);

    return { cancel : () => stop(false) };
}

export { exportVideo };
