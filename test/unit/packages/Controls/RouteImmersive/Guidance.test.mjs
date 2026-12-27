import test from "node:test";
import assert from "node:assert";
import { register } from "node:module";

register("../../../module-loader.mjs", import.meta.url);
const { sample } = await import("../../../../../src/packages/Controls/RouteImmersive/PhotoSelection.js");
const { pathAhead, nextTurn, allTurns } = await import("../../../../../src/packages/Controls/RouteImmersive/Guidance.js");

// 100 m vers le nord puis 100 m vers l'est : virage à droite
const points = sample([[2.36, 48.86], [2.36, 48.8609], [2.36137, 48.8609]]);

test("la flèche part droit devant", () => {
    const path = pathAhead(points, points[0], 0);
    assert.ok(path.length > 1);
    assert.ok(path.every(([x, z]) => Math.abs(x) < 1 && z > 2));
});

test("le virage à droite est annoncé avec sa distance", () => {
    const turn = nextTurn(points, 40);
    assert.strictEqual(turn.side, "droite");
    assert.ok(Math.abs(turn.distance - 60) <= 20);
});

test("pas d'annonce sur une ligne droite", () => {
    assert.strictEqual(nextTurn(points, 130), null);
});

test("un virage donne un seul repère", () => {
    const turns = allTurns(points);
    assert.strictEqual(turns.length, 1);
    assert.strictEqual(turns[0].side, "droite");
    assert.ok(Math.abs(turns[0].at - 100) <= 20);
});
