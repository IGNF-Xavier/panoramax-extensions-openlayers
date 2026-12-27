import test from "node:test";
import assert from "node:assert";
import { tileWindow } from "../../../../../src/packages/Controls/RouteImmersive/Tiles.js";

const GRID = { cols : 8, rows : 4 };
const see = (yaw, hfov = 90) => tileWindow(GRID, { yaw, pitch : 0, roll : 0 }, [1280, 720], hfov);

test("devant, 6 tuiles sur 32 suffisent", () => {
    assert.deepStrictEqual(see(10), { col : 3, row : 1, cols : 3, rows : 2 });
});

test("vers l'arrière, la fenêtre franchit le raccord à 360°", () => {
    assert.deepStrictEqual(see(190), { col : 7, row : 1, cols : 3, rows : 2 });
});

test("un champ plus étroit demande moins de colonnes", () => {
    assert.strictEqual(see(0, 60).cols, 2);
});
