/**
 * @module FrameBuffer
 * @description Préchargement des photos et projection en images tournées dans le sens de la marche (WebGL 2).
 * @private
 */

const AHEAD = 18;          // images préparées en avance
const BEHIND = 3;          // images conservées derrière
const PARALLEL = 4;        // téléchargements simultanés
const MAX_SOURCE = 5760;   // largeur maximale d'un panorama (px)
const HFOV = 90;           // champ horizontal restitué (°)
const ZOOM = 1.14;         // grossissement maximal du travelling avant

const VERTEX = `#version 300 es
    in vec2 position;
    out vec2 screen;
    void main () { screen = position; gl_Position = vec4(position, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
    precision highp float;
    uniform sampler2D pano;
    uniform vec2 extent;                 // demi-largeur et demi-hauteur du plan image
    uniform float yaw, pitch, roll;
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
        color = textureGrad(pano, uv, dx, dy);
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
        render (image, size, view) {
            [canvas.width, canvas.height] = size;
            gl.viewport(0, 0, size[0], size[1]);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
            const x = Math.tan(rad(HFOV / 2));
            gl.uniform2f(u("extent"), x, x * size[1] / size[0]);
            gl.uniform1f(u("yaw"), rad(view.yaw));
            gl.uniform1f(u("pitch"), rad(view.pitch));
            gl.uniform1f(u("roll"), rad(view.roll));
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            return canvas.transferToImageBitmap();
        }
    };
}

/**
 * Réserve d'images autour de la position de lecture.
 * @param {Array} frames suite issue de Selection.choose
 */
function createBuffer (frames, metadata) {
    const renderer = createRenderer();
    const images = new Map();      // indice -> image prête
    const pending = new Map();     // indice -> annulation
    const failed = new Set();
    let center = 0;
    let parallel = PARALLEL;
    let size = [1280, 720];
    let closed = false;

    async function load (index, signal) {
        const { photo, point } = frames[index];
        const meta = metadata.get(photo.id);
        const response = await fetch(meta.url, { signal });
        if (!response.ok) {
            throw new Error("image : HTTP " + response.status);
        }
        const blob = await response.blob();
        if (!photo.is360) {
            // photo classique : ramenée tout de suite à la taille d'affichage
            const full = await createImageBitmap(blob);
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
        const resize = meta.width > renderer.maxSize ?
            { resizeWidth : renderer.maxSize, resizeQuality : "medium" } : {};
        const source = await createImageBitmap(blob, resize);
        const yaw = (point.heading - photo.heading + 360) % 360;
        const image = renderer.render(source, size, { yaw, pitch : meta.pitch, roll : meta.roll });
        source.close();
        return image;
    }

    const wanted = (i) => i >= center - BEHIND && i <= center + AHEAD;

    function fill () {
        if (closed) {
            return;
        }
        for (let i = center; i <= Math.min(frames.length - 1, center + AHEAD) && pending.size < parallel; i++) {
            if (!frames[i].photo || images.has(i) || pending.has(i) || failed.has(i)) {
                continue;
            }
            const abort = new AbortController();
            pending.set(i, abort);
            load(i, abort.signal).then((image) => {
                if (closed || !wanted(i)) {
                    image.close();
                } else {
                    images.set(i, image);
                }
            }).catch((error) => {
                if (error.name !== "AbortError") {
                    console.warn("photo ignorée", frames[i].photo.id, error);
                    failed.add(i);
                }
            }).finally(() => {
                pending.delete(i);
                fill();
            });
        }
    }

    function clear () {
        images.forEach((image) => image.close());
        images.clear();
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
        seek (index) {
            center = index;
            images.forEach((image, i) => {
                if (!wanted(i)) {
                    image.close();
                    images.delete(i);
                }
            });
            pending.forEach((abort, i) => wanted(i) || abort.abort());
            fill();
        },
        resize (next) {
            if (next[0] !== size[0] || next[1] !== size[1]) {
                size = next;
                clear();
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
            clear();
        }
    };
}

/** Dessine une image en plein cadre, grossie autour du point de fuite. */
function draw (context, image, zoom, alpha) {
    const { width, height } = context.canvas;
    const scale = Math.max(width / image.width, height / image.height) * zoom;
    context.globalAlpha = alpha;
    context.drawImage(image,
        (width - image.width * scale) / 2, (height - image.height * scale) / 2,
        image.width * scale, image.height * scale);
    context.globalAlpha = 1;
}

export { ZOOM, createBuffer, draw };
