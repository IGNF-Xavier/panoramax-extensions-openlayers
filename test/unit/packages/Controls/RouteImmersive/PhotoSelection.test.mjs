import test from "node:test";
import assert from "node:assert";
import * as S from "../../../../../src/packages/Controls/RouteImmersive/PhotoSelection.js";

// rue rectiligne d'environ 200 m vers le nord
const LINE = [[2.36, 48.86], [2.36, 48.8618]];
const NOW = Date.parse("2026-06-01");

const photo = (id, lat, extra) => Object.assign(
    { id, sequence : "a", coord : [2.36, lat], heading : 0, time : Date.parse("2026-01-01"), is360 : true }, extra);
const street = (sequence, extra, offset = 0) => Array.from({ length : 21 }, (_, i) =>
    photo(`${sequence}${i}`, 48.86 + i * 0.00009, Object.assign({ sequence, coord : [2.36 + offset, 48.86 + i * 0.00009] }, extra)));
const run = (photos, profile = "car") => {
    const points = S.sample(LINE);
    return S.choose(points, S.candidates(points, photos, profile, NOW));
};

test("l'itinéraire est échantillonné tous les 10 m, cap au nord", () => {
    const points = S.sample(LINE);
    assert.strictEqual(points.length, 20);
    assert.ok(points.every((p) => Math.abs(p.heading) < 0.1));
});

test("une séquence continue est préférée à des sauts entre séquences", () => {
    const frames = run([...street("a", {}, 0.00005), ...street("b", {}, -0.00006)]);
    assert.strictEqual(new Set(frames.map((f) => f.photo.sequence)).size, 1);
});

test("une photo classique tournée à contresens est écartée", () => {
    const frames = run(street("a", { is360 : false, heading : 180 }));
    assert.ok(frames.every((f) => f.photo === null));
});

test("le 360° l'emporte sur la photo classique", () => {
    const frames = run([...street("flat", { is360 : false }), ...street("pano")]);
    assert.ok(frames.every((f) => f.photo.sequence === "pano"));
});

test("un trou de couverture est signalé", () => {
    const frames = run(street("a").filter((_, i) => i < 6 || i > 14));
    assert.ok(frames.some((f) => f.photo === null));
});

// street() prend les photos du sud vers le nord ; « retour » les prend du nord au sud
const retour = (sequence, offset) => street(sequence, {}, offset)
    .map((p, i) => Object.assign(p, { time : p.time + (20 - i) * 1000 }));
const aller = (sequence, offset) => street(sequence, {}, offset)
    .map((p, i) => Object.assign(p, { time : p.time + i * 1000 }));

test("le sens de circulation est déduit de l'ordre de prise de vue", () => {
    assert.ok(S.angleBetween(S.travelHeadings(aller("a")).get("a10"), 0) < 1);
    assert.ok(S.angleBetween(S.travelHeadings(retour("b")).get("b10"), 180) < 1);
});

test("on suit la séquence roulant dans le sens du trajet, même un peu plus loin de l'axe", () => {
    for (const profile of ["car", "pedestrian"]) {
        const frames = run([...aller("droite", 0.00008), ...retour("gauche", -0.00002)], profile);
        assert.ok(frames.every((f) => f.photo.sequence === "droite"), profile);
    }
});

test("une séquence à contresens reste préférée à un trou", () => {
    assert.ok(run(retour("b")).every((f) => f.photo));
});

test("en voiture, à sens égal, la voie de droite l'emporte", () => {
    const frames = run([...aller("gauche", -0.00004), ...aller("droite", 0.00006)]);
    assert.ok(frames.every((f) => f.photo.sequence === "droite"));
});

test("la ligne est recomposée à partir des tronçons quand la géométrie globale manque", () => {
    const part = (coordinates) => ({ geometry : { type : "LineString", coordinates } });
    const line = S.lineOf({ routeGeometry : null, routeInstructions : [part([[1, 1], [2, 2]]), part([[2, 2], [3, 3]])] });
    assert.deepStrictEqual(line, [[1, 1], [2, 2], [3, 3]]);
});

test("sans cap enregistré, la photo prend le sens de la marche, même vers le sud", () => {
    const south = Array.from({ length : 21 }, (_, i) =>
        photo(`n${i}`, 48.8618 - i * 0.00009, { sequence : "n", time : Date.parse("2026-01-01") + i * 5000 }));
    const points = S.sample([LINE[1], LINE[0]]);
    const frames = S.choose(points, S.candidates(points, south, "pedestrian", NOW));
    assert.ok(frames.every((f) => f.photo && Math.abs(f.photo.heading - 180) < 1));
});

test("les instructions fusionnées par le widget Route ne sont pas parcourues deux fois", () => {
    const part = (coordinates) => ({ geometry : { coordinates } });
    const line = S.lineOf({ routeInstructions : [
        part([[1, 1], [2, 2]]),
        // fusion des deux suivantes, qui restent dans la liste
        part([[2, 2], [3, 3], [4, 4], [5, 5]]), part([[3, 3], [4, 4]]), part([[4, 4], [5, 5]]),
        // demi-tour : mêmes points en sens inverse, à conserver
        part([[5, 5], [4, 4]])
    ] });
    assert.deepStrictEqual(line, [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [4, 4]]);
});

test("un serveur saturé n'est gardé que là où aucune autre photo ne couvre le point", async () => {
    const { avoid } = await import("../../../../../src/packages/Controls/RouteImmersive/PhotoSelection.js");
    const state = (host) => ({ photo : { host } });
    const list = [[state("a"), state("b")], [state("a")], []];
    const kept = avoid(list, (photo) => photo.host === "a");
    assert.deepStrictEqual(kept, [[list[0][1]], [list[1][0]], []]);
});
