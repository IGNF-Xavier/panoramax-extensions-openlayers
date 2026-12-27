import test from "node:test";
import assert from "node:assert";
import { register } from "node:module";

register("../../../module-loader.mjs", import.meta.url);
const T = await import("../../../../../src/packages/Controls/RouteImmersive/Trip.js");
const { isNight } = await import("../../../../../src/packages/Controls/RouteImmersive/PhotoSelection.js");

const frame = (at, photo) => ({ point : { at }, photo : photo ? { id : at } : null });

test("la couverture se compte en distance", () => {
    const { percent, gaps } = T.coverage([frame(0, true), frame(100, false), frame(300, true)], 400);
    assert.strictEqual(percent, 50);
    assert.deepStrictEqual(gaps, [{ from : 100, to : 300 }]);
});

test("un tronçon manquant, même court, empêche d'annoncer 100 %", () => {
    assert.strictEqual(T.coverage([frame(0, true), frame(9990, false), frame(10000, true)], 10010).percent, 99);
});

test("on ralentit au virage et pas loin de lui", () => {
    const turns = [{ at : 200 }];
    assert.strictEqual(T.slowdown(turns, 100), 1);
    assert.ok(Math.abs(T.slowdown(turns, 195) - 0.45) < 1e-9);
    assert.ok(T.slowdown(turns, 160) < 1 && T.slowdown(turns, 160) > 0.45);
    assert.strictEqual(T.slowdown(turns, 230), 1);
});

test("le nom vient de la voie orientée comme le trajet, pas de la rue transversale", () => {
    const points = [0, 1, 2].map((i) => ({ coord : [2.36, 48.86 + i * 0.00009], heading : 0 }));
    const roads = [
        { name : "Rue Droite", line : [[2.36004, 48.8599], [2.36004, 48.8604]] },
        { name : "Rue en Travers", line : [[2.3598, 48.86009], [2.3602, 48.86009]] }
    ];
    assert.deepStrictEqual(T.namesAlong(points, roads), ["Rue Droite", "Rue Droite", "Rue Droite"]);
});

test("le lien de partage se relit et conserve le reste du fragment", () => {
    const hash = T.writeShare("#zoom=4", { points : [[2.3364, 48.8606], null, [2.3488, 48.8534]],
        transport : "Voiture", computation : "fastest", position : 812.4 });
    assert.ok(hash.startsWith("zoom=4&"));
    assert.deepStrictEqual(T.readShare(`#${hash}`), { points : [[2.3364, 48.8606], [2.3488, 48.8534]],
        transport : "Voiture", computation : "fastest", position : 812 });
    assert.strictEqual(T.readShare("#itineraire=abc"), null);
    assert.strictEqual(T.readShare(""), null);
});

test("jour et nuit selon la hauteur du soleil", () => {
    const paris = [2.35, 48.86];
    assert.strictEqual(isNight({ time : Date.parse("2026-12-21T11:00:00Z"), coord : paris }), false);
    assert.strictEqual(isNight({ time : Date.parse("2026-12-21T19:00:00Z"), coord : paris }), true);
    assert.strictEqual(isNight({ time : Date.parse("2026-06-21T19:00:00Z"), coord : paris }), false);
});

test("un creux étroit (pont, quai) disparaît du profil, une vraie pente reste", () => {
    const flat = Array.from({ length : 100 }, (_, i) => ({ at : i * 16, z : i > 40 && i < 46 ? 27 : 36 }));
    const clean = T.smoothProfile(flat);
    assert.ok(clean.heights.every((point) => point.z === 36));
    assert.strictEqual(clean.up, 0);
    const slope = Array.from({ length : 100 }, (_, i) => ({ at : i * 16, z : 30 + i / 2 }));
    assert.ok(Math.abs(T.smoothProfile(slope).up - 49.5) <= 1);
});

test("sur un long intervalle sans image, la position suit le tracé", () => {
    // un coude : 20 m vers le nord puis 20 m vers l'est
    const points = [[0, 0], [0, 1], [0, 2], [1, 2], [2, 2]].map((coord, i) => ({ at : i * 10, coord }));
    assert.deepStrictEqual(T.positionAt(points, 0), [0, 0]);
    assert.deepStrictEqual(T.positionAt(points, 15), [0, 1.5]);
    assert.deepStrictEqual(T.positionAt(points, 35), [1.5, 2]);
    assert.deepStrictEqual(T.positionAt(points, 99), [2, 2]);
});
