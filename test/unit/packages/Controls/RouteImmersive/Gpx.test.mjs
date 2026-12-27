import test from "node:test";
import assert from "node:assert";

const { toGpx } = await import("../../../../../src/packages/Controls/RouteImmersive/Gpx.js");

test("la trace reprend tous les sommets, latitude et longitude à leur place", () => {
    const gpx = toGpx([[2.4, 48.86], [2.41, 48.87]]);
    assert.match(gpx, /<trkpt lat="48.860000" lon="2.400000"><\/trkpt>/);
    assert.strictEqual(gpx.match(/<trkpt /g).length, 2);
    assert.ok(!gpx.includes("<ele>"));
});

test("les altitudes sont interpolées le long du tracé", () => {
    // deux pas d'environ 111 m vers le nord
    const gpx = toGpx([[2, 48], [2, 48.001], [2, 48.002]], [{ at : 0, z : 10 }, { at : 221.08, z : 30 }]);
    assert.deepStrictEqual(gpx.match(/<ele>[^<]+/g), ["<ele>10.0", "<ele>20.0", "<ele>30.0"]);
});
