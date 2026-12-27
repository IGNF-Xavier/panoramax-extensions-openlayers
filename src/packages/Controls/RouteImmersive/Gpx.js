/** Distance en mètres entre deux positions [lon, lat] proches. */
const distance = (a, b) => {
    const k = Math.cos((a[1] + b[1]) * Math.PI / 360);
    return Math.hypot((b[0] - a[0]) * 111320 * k, (b[1] - a[1]) * 110540);
};

/** Altitude à une distance donnée du départ, interpolée entre les points du profil {at, z}. */
const heightAt = (heights, at) => {
    const next = heights.findIndex((point) => point.at >= at);
    if (next <= 0) {
        return heights[next < 0 ? heights.length - 1 : 0].z;
    }
    const from = heights[next - 1];
    const to = heights[next];
    return from.z + (to.z - from.z) * (at - from.at) / (to.at - from.at || 1);
};

/**
 * Trace GPX 1.1 de l'itinéraire, avec les altitudes si le profil est connu.
 *
 * @param {Array} line - géométrie de l'itinéraire [[lon, lat], ...]
 * @param {Array} [heights] - profil altimétrique {at, z}
 * @param {String} [name] - nom de la trace (texte sans balise)
 * @returns {String} contenu du fichier
 */
const toGpx = (line, heights, name = "Itinéraire") => {
    let at = 0;
    const points = line.map((coord, i) => {
        at += i ? distance(line[i - 1], coord) : 0;
        const elevation = heights && heights.length ? `<ele>${heightAt(heights, at).toFixed(1)}</ele>` : "";
        return `<trkpt lat="${Number(coord[1]).toFixed(6)}" lon="${Number(coord[0]).toFixed(6)}">${elevation}</trkpt>`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="geopf-extensions-openlayers" xmlns="http://www.topografix.com/GPX/1/1">
<trk>
<name>${name}</name>
<trkseg>
${points.join("\n")}
</trkseg>
</trk>
</gpx>
`;
};

export { toGpx };
