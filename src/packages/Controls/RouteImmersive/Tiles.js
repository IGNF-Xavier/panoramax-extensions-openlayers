/**
 * @module Tiles
 * @description Tuiles d'un panorama HD réellement visibles dans la vue : inutile de charger le reste.
 * @private
 */

const rad = (d) => d * Math.PI / 180;
const STEPS = 24; // points essayés par côté de l'image

/**
 * Fenêtre de tuiles couvrant la vue ; même projection que le nuanceur de FrameBuffer.
 *
 * @param {Object} grid - {cols, rows} du panorama
 * @param {Object} view - {yaw, pitch, roll} en degrés
 * @param {Array} size - [largeur, hauteur] de l'image à produire
 * @param {Number} hfov - champ horizontal (°)
 * @returns {Object} {col, row, cols, rows} ; col + cols peut dépasser la grille (raccord à 360°)
 */
const tileWindow = (grid, view, size, hfov) => {
    const x = Math.tan(rad(hfov / 2));
    const y = x * size[1] / size[0];
    const yaw = rad(view.yaw), pitch = rad(view.pitch), roll = rad(view.roll);
    const columns = new Set();
    let top = grid.rows - 1;
    let bottom = 0;
    for (let i = 0; i <= STEPS; i++) {
        for (let j = 0; j <= STEPS; j++) {
            let dx = (2 * i / STEPS - 1) * x, dy = (2 * j / STEPS - 1) * y, dz = 1;
            const length = Math.hypot(dx, dy, dz);
            dx /= length;
            dy /= length;
            dz /= length;
            [dx, dz] = [dx * Math.cos(yaw) + dz * Math.sin(yaw), dz * Math.cos(yaw) - dx * Math.sin(yaw)];
            [dy, dz] = [dy * Math.cos(pitch) - dz * Math.sin(pitch), dy * Math.sin(pitch) + dz * Math.cos(pitch)];
            [dx, dy] = [dx * Math.cos(roll) - dy * Math.sin(roll), dx * Math.sin(roll) + dy * Math.cos(roll)];
            const u = 0.5 + Math.atan2(dx, dz) / (2 * Math.PI);
            const v = 0.5 - Math.asin(Math.max(-1, Math.min(1, dy))) / Math.PI;
            columns.add(Math.floor(u * grid.cols) % grid.cols);
            const row = Math.min(grid.rows - 1, Math.floor(v * grid.rows));
            top = Math.min(top, row);
            bottom = Math.max(bottom, row);
        }
    }
    // la plus petite suite de colonnes sur le cercle : elle commence après le plus grand vide
    const sorted = [...columns].sort((a, b) => a - b);
    let col = sorted[0];
    let gap = sorted[0] + grid.cols - sorted[sorted.length - 1];
    let end = sorted[sorted.length - 1];
    for (let k = 1; k < sorted.length; k++) {
        if (sorted[k] - sorted[k - 1] > gap) {
            gap = sorted[k] - sorted[k - 1];
            col = sorted[k];
            end = sorted[k - 1];
        }
    }
    const cols = (end - col + grid.cols) % grid.cols + 1;
    return { col : col, row : top, cols : cols, rows : bottom - top + 1 };
};

export { tileWindow };
