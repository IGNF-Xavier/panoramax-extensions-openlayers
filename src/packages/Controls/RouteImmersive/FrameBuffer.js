/**
 * @module FrameBuffer
 * @description Préchargement des photos et projection en images tournées dans le sens de la marche (WebGL 2).
 * @private
 */

import { tileWindow } from "./Tiles";

const AHEAD = 18;          // images préparées en avance
const BEHIND = 3;          // images conservées derrière
const PARALLEL = 4;        // téléchargements simultanés
const MAX_SOURCE = 5760;   // largeur maximale d'un panorama (px)
const HFOV = 90;           // champ horizontal restitué (°)
const ZOOM = 1.14;         // grossissement maximal du travelling avant
const RETRIES = 8;         // essais d'une photo refusée par un serveur saturé

/** Attente avant un nouvel essai : 5, 10, 20 puis 30 s. */
const retryDelay = (attempt) => Math.min(30000, 5000 * 2 ** (attempt - 1));

const VERTEX = `#version 300 es
    in vec2 position;
    out vec2 screen;
    void main () { screen = position; gl_Position = vec4(position, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
    precision highp float;
    uniform sampler2D pano;
    uniform vec2 extent;                 // demi-largeur et demi-hauteur du plan image
    uniform float yaw, pitch, roll;
    uniform vec4 crop;                   // partie du panorama présente dans la texture
    in vec2 screen;
    out vec4 color;
    const float PI = 3.141592653589793;
    void main () {
        vec3 d = normalize(vec3(screen * extent, 1.0));
        // cap : sens de la marche par rapport au centre de la photo
        d = vec3(d.x * cos(yaw) + d.z * sin(yaw), d.y, d.z * cos(yaw) - d.x * sin(yaw));
        // assiette de la caméra à la prise de vue
        d = vec3(d.x, d.y * cos(pitch) - d.z * sin(pitch), d.y * sin(pitch) + d.z * cos(pitch));
        d = vec3(d.x * cos(roll) - d.y * sin(roll), d.x * sin(roll) + d.y * cos(roll), d.z);
        vec2 uv = vec2(0.5 + atan(d.x, d.z) / (2.0 * PI), 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI);
        // textureGrad : évite une couture au raccord des bords du panorama
        vec2 dx = dFdx(uv), dy = dFdy(uv);
        dx.x -= floor(dx.x + 0.5);
        dy.x -= floor(dy.x + 0.5);
        vec2 inside = vec2(fract(uv.x - crop.x), uv.y - crop.y);
        color = textureGrad(pano, inside / crop.zw, dx / crop.zw, dy / crop.zw);
    }`;

const rad = (d) => d * Math.PI / 180;

function createRenderer () {
    const canvas = new OffscreenCanvas(1280, 720);
    const gl = canvas.getContext("webgl2");
    if (!gl) {
        throw new Error("WebGL 2 indisponible dans ce navigateur");
    }
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            throw new Error(gl.getShaderInfoLog(shader));
        }
        gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    const u = (name) => gl.getUniformLocation(program, name);
    const maxSize = Math.min(MAX_SOURCE, gl.getParameter(gl.MAX_TEXTURE_SIZE));

    return {
        maxSize,
        render (image, size, view, crop = [0, 0, 1, 1]) {
            [canvas.width, canvas.height] = size;
            gl.viewport(0, 0, size[0], size[1]);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
            const x = Math.tan(rad(HFOV / 2));
            gl.uniform2f(u("extent"), x, x * size[1] / size[0]);
            gl.uniform1f(u("yaw"), rad(view.yaw));
            gl.uniform1f(u("pitch"), rad(view.pitch));
            gl.uniform1f(u("roll"), rad(view.roll));
            gl.uniform4f(u("crop"), ...crop);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            return canvas.transferToImageBitmap();
        }
    };
}

/**
 * Réserve d'images autour de la position de lecture.
 * @param {Array} frames suite issue de Selection.choose
 */
function createBuffer (frames, metadata, onBusy) {
    const renderer = createRenderer();
    const images = new Map();      // indice -> image prête
    const pending = new Map();     // indice -> annulation
    const failed = new Set();
    const stale = new Set();       // images à refaire à la nouvelle taille, montrées en attendant
    let center = 0;
    let parallel = PARALLEL;
    let size = [1280, 720];
    let closed = false;
    const busyHosts = new Set();   // serveurs qui ont refusé : on leur demande une image, pas ses tuiles
    const attempts = new Map();    // indice -> essais refusés
    const blockedUntil = new Map();   // serveur -> date du prochain essai
    const timers = new Map();

    async function bitmap (url, signal, options) {
        let response;
        try {
            response = await fetch(url, { signal });
        } catch (error) {
            // un refus « 429 » sans en-tête CORS arrive ici comme une panne réseau
            if (error.name !== "AbortError") {
                error.busy = true;
            }
            throw error;
        }
        if (!response.ok) {
            const error = new Error("image : HTTP " + response.status);
            error.busy = response.status === 429 || response.status === 503;
            throw error;
        }
        return createImageBitmap(await response.blob(), options);
    }

    /** Assemble les tuiles visibles d'un panorama HD et les projette. */
    async function loadTiles (meta, view, signal) {
        const grid = meta.tiles;
        const part = tileWindow(grid, view, size, HFOV);
        const sheet = new OffscreenCanvas(part.cols * grid.width, part.rows * grid.height);
        const context = sheet.getContext("2d");
        const jobs = [];
        for (let c = 0; c < part.cols; c++) {
            for (let r = 0; r < part.rows; r++) {
                const url = grid.url.replace("{TileCol}", (part.col + c) % grid.cols).replace("{TileRow}", part.row + r);
                jobs.push(bitmap(url, signal).then((tile) => {
                    context.drawImage(tile, c * grid.width, r * grid.height);
                    tile.close();
                }));
            }
        }
        await Promise.all(jobs);
        return renderer.render(sheet, size, view,
            [part.col / grid.cols, part.row / grid.rows, part.cols / grid.cols, part.rows / grid.rows]);
    }

    const hostOf = (i) => new URL(metadata.get(frames[i].photo.id).url, window.location.href).host;
    const waiting = (i) => !!frames[i]?.photo && !images.has(i) && Date.now() < (blockedUntil.get(hostOf(i)) || 0);

    /** Un serveur a refusé : on ne lui redemande rien avant un moment, les autres continuent. */
    function refused (host, count) {
        const until = Math.max(blockedUntil.get(host) || 0, Date.now() + retryDelay(count));
        blockedUntil.set(host, until);
        clearTimeout(timers.get(host));
        timers.set(host, setTimeout(fill, until - Date.now() + 50));
        busyHosts.add(host);
        if (onBusy) {
            onBusy(host);
        }
    }

    async function load (index, signal) {
        const { photo, point } = frames[index];
        const meta = metadata.get(photo.id);
        if (!photo.is360) {
            // photo classique : ramenée tout de suite à la taille d'affichage
            const full = await bitmap(meta.url, signal);
            const scale = Math.min(1, Math.max(size[0] / full.width, size[1] / full.height) * ZOOM);
            if (scale === 1) {
                return full;
            }
            // recadrage sur la partie visible, pour ne pas garder les bords hors champ
            const width = Math.min(full.width, Math.ceil(size[0] * ZOOM / scale));
            const small = await createImageBitmap(full, Math.floor((full.width - width) / 2), 0, width, full.height, {
                resizeWidth : Math.round(width * scale),
                resizeHeight : Math.round(full.height * scale),
                resizeQuality : "medium"
            });
            full.close();
            return small;
        }
        const view = { yaw : (point.heading - photo.heading + 360) % 360, pitch : meta.pitch, roll : meta.roll };
        const host = hostOf(index);
        if (meta.tiles && !busyHosts.has(host)) {
            try {
                return await loadTiles(meta, view, signal);
            } catch (error) {
                if (error.name === "AbortError" || error.busy) {
                    throw error;
                }
                // tuiles indisponibles : le panorama entier
            }
        }
        const resize = meta.width > renderer.maxSize ?
            { resizeWidth : renderer.maxSize, resizeQuality : "medium" } : {};
        const source = await bitmap(meta.url, signal, resize);
        const image = renderer.render(source, size, view);
        source.close();
        return image;
    }

    const wanted = (i) => i >= center - BEHIND && i <= center + AHEAD;

    function fill () {
        if (closed) {
            return;
        }
        // tant qu'il n'y a rien à montrer, la photo courante se charge seule : décoder plusieurs
        // panoramas à la fois retarderait son affichage
        const alone = !!frames[center].photo && !images.has(center) && !failed.has(center);
        const limit = alone ? 1 : parallel;
        const last = alone ? center : Math.min(frames.length - 1, center + AHEAD);
        for (let i = center; i <= last && (pending.size < limit || (alone && i === center)); i++) {
            if (!frames[i].photo || (images.has(i) && !stale.has(i)) || pending.has(i) || failed.has(i)) {
                continue;
            }
            if (waiting(i)) {
                continue;
            }
            const abort = new AbortController();
            pending.set(i, abort);
            load(i, abort.signal).then((image) => {
                if (closed || !wanted(i) || pending.get(i) !== abort) {
                    image.close();
                } else {
                    if (images.has(i)) {
                        images.get(i).close();
                    }
                    images.set(i, image);
                    stale.delete(i);
                }
            }).catch((error) => {
                const count = error.busy ? (attempts.get(i) || 0) + 1 : 0;
                if (count && count <= RETRIES) {
                    // serveur saturé : on patiente, la photo n'est pas perdue
                    if (pending.get(i) === abort) {
                        attempts.set(i, count);
                        refused(hostOf(i), count);
                    }
                } else if (error.name !== "AbortError") {
                    console.warn("photo ignorée", frames[i].photo.id, error);
                    failed.add(i);
                }
            }).finally(() => {
                if (pending.get(i) === abort) {
                    pending.delete(i);
                }
                fill();
            });
        }
    }

    function clear () {
        images.forEach((image) => image.close());
        images.clear();
        stale.clear();
        pending.forEach((abort) => abort.abort());
        failed.clear();
    }

    return {
        get : (i) => images.get(i),
        /** Nombre d'images préparées simultanément. */
        pace (count) {
            if (count !== parallel) {
                parallel = count;
                fill();
            }
        },
        failed : (i) => failed.has(i),
        /** Vrai si la photo courante ou l'une des suivantes attend un serveur saturé. */
        blocked : () => waiting(center) || waiting(center + 1) || waiting(center + 2),
        /** Serveurs qui ont refusé au moins une demande. */
        busy : () => busyHosts,
        /** Remplace la suite du trajet à partir d'une position ; les images d'avant sont conservées. */
        replace (next, from) {
            frames = next;
            const later = (key) => key >= from;
            [...images.keys()].filter(later).forEach((i) => {
                images.get(i).close();
                images.delete(i);
            });
            [...pending.keys()].filter(later).forEach((i) => {
                pending.get(i).abort();
                pending.delete(i);
            });
            [stale, failed].forEach((set) => [...set].filter(later).forEach((i) => set.delete(i)));
            [...attempts.keys()].filter(later).forEach((i) => attempts.delete(i));
            fill();
        },
        seek (index) {
            center = index;
            images.forEach((image, i) => {
                if (!wanted(i)) {
                    image.close();
                    images.delete(i);
                    stale.delete(i);
                }
            });
            pending.forEach((abort, i) => wanted(i) || abort.abort());
            fill();
        },
        resize (next) {
            // moins haut à largeur égale : les images préparées conviennent, draw() rogne le ciel
            // (et quelques pixels de plus se rattrapent à l'affichage)
            if (next[0] !== size[0] || next[1] > size[1] * 1.02) {
                size = next;
                // les images déjà là restent affichables : pas d'écran noir pendant qu'on les refait
                images.forEach((image, i) => stale.add(i));
                pending.forEach((abort) => abort.abort());
                pending.clear();
                failed.clear();
                fill();
            }
        },
        /** Nombre d'images consécutives prêtes (ou sans photo) à partir de la position. */
        ready () {
            let n = 0;
            for (let i = center; i < frames.length; i++, n++) {
                if (frames[i].photo && !images.has(i) && !failed.has(i)) {
                    break;
                }
            }
            return n;
        },
        close () {
            closed = true;
            timers.forEach(clearTimeout);
            clear();
        }
    };
}

/**
 * Dessine une image en plein cadre, grossie autour du point de fuite. Trop haute pour le cadre, elle est
 * calée en bas : c'est le ciel qu'on rogne, la route reste en place.
 */
function draw (context, image, zoom, alpha) {
    const { width, height } = context.canvas;
    const fit = Math.max(width / image.width, height / image.height);
    const scale = fit * zoom;
    context.globalAlpha = alpha;
    context.drawImage(image,
        (width - image.width * scale) / 2, height - image.height * (fit + scale) / 2,
        image.width * scale, image.height * scale);
    context.globalAlpha = 1;
}

export { ZOOM, createBuffer, draw };
