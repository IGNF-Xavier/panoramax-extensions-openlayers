import "../../CSS/Controls/RouteImmersive/GPFrouteImmersive.css";

import Map from "ol/Map";
import View from "ol/View";
import Overlay from "ol/Overlay";
import Feature from "ol/Feature";
import Point from "ol/geom/Point";
import LineString from "ol/geom/LineString";
import TileLayer from "ol/layer/Tile";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import XYZ from "ol/source/XYZ";
import { Circle, Fill, Stroke, Style } from "ol/style";
import { fromLonLat } from "ol/proj";

import Control from "../Control";
import Logger from "../../Utils/LoggerByDefault";
import SelectorID from "../../Utils/SelectorID";
import RouteImmersiveDOM from "./RouteImmersiveDOM";
import * as PhotoSelection from "./PhotoSelection";
import { fetchPhotos, fetchMetadata } from "./PhotoSource";
import { createBuffer } from "./FrameBuffer";
import { paintFrame } from "./Painter";
import { allTurns } from "./Guidance";
import { exportVideo } from "./VideoExport";

var logger = Logger.getLogger("routeimmersive");

const START_BUFFER = 12; // images prêtes avant de (re)partir
const ORTHO = "https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0" +
    "&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg" +
    "&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}";

/**
 * @classdesc
 * Itinéraire immersif : parcourt en photos Panoramax le trajet calculé par le widget Route,
 * et permet d'en exporter une vidéo.
 *
 * @alias ol.control.RouteImmersive
 * @module RouteImmersive
 */
class RouteImmersive extends Control {

    /**
     * @constructor
     * @param {Object} options - options
     * @param {Object} options.route - widget ol.control.Route dont on suit les calculs
     * @param {String} [options.endpoint="https://api.panoramax.xyz/api"] - API Panoramax
     * @param {Number} [options.speed=16] - vitesse de lecture en m/s (10, 16 ou 35)
     * @param {Boolean} [options.videoExport=true] - propose l'export vidéo
     * @fires routeimmersive:open
     * @fires routeimmersive:close
     * @fires routeimmersive:export
     * @example
     *  var route = new ol.control.Route({});
     *  map.addControl(route);
     *  map.addControl(new ol.control.RouteImmersive({ route : route }));
     */
    constructor (options) {
        options = options || {};
        super(options);

        if (!options.route) {
            throw new Error("RouteImmersive : l'option 'route' (widget Route) est obligatoire");
        }
        /**
         * Nom de la classe (heritage)
         * @private
         */
        this.CLASSNAME = "RouteImmersive";
        this.options = Object.assign({
            endpoint : "https://api.panoramax.xyz/api",
            speed : 16,
            videoExport : true
        }, options);
        this._uid = SelectorID.generate();

        this._trip = null; // {frames, metadata, buffer}
        this._current = 0;
        this._progressRatio = 0;
        this._playing = false;
        this._export = null; // export vidéo en cours
        this._request = 0;
        this._isOpen = false;

        const container = this._createMainContainerElement();
        (this.element) ? this.element.appendChild(container) : this.element = container;

        this._bindElements();
        this._onCompute = () => this._onRouteComputed();
        this._onNewResults = () => this._reset(false);
        // demande de confirmation avant de fermer la page pendant un export
        this._onBeforeUnload = (e) => {
            e.preventDefault();
            e.returnValue = "Export vidéo en cours";
        };
        this._onMapClick = (e) => this._closeOtherPanel(e);
    }

    /**
     * Overwrite OpenLayers setMap method
     *
     * @param {Map} map - Map.
     */
    setMap (map) {
        const route = this.options.route;
        if (map) {
            route.on("route:compute", this._onCompute);
            route.on("route:newresults", this._onNewResults);
        } else {
            route.un("route:compute", this._onCompute);
            route.un("route:newresults", this._onNewResults);
            this._reset(false);
            this._endExport();
        }
        super.setMap(map);
        // habillage commun des boutons et panneaux de la carte (thème Classic)
        if (map) {
            map.getTargetElement().classList.add("gpf-immersive-theme");
            map.getTargetElement().addEventListener("click", this._onMapClick);
        }
    }

    /**
     * Ouvre la vue immersive sur le dernier itinéraire calculé.
     * @returns {Promise} résolue quand la vue est affichée
     */
    async open () {
        const data = this.options.route.getData();
        const line = PhotoSelection.lineOf(data.results);
        if (!this.getMap() || line.length < 2 || this._abort) {
            return;
        }
        this._openButton.disabled = true;
        const abort = this._abort = new AbortController();
        try {
            const resume = !!this._trip;
            if (!this._trip) {
                await this._prepare(line, data.transport, abort.signal);
            }
            if (abort.signal.aborted || !this._trip) {
                return;
            }
            const map = this.getMap();
            const frame = this._trip.frames[this._current];
            // zoom sur le lieu avant de fondre vers la rue
            await new Promise((resolve) => map.getView().animate({
                center : fromLonLat(frame.point.coord, map.getView().getProjection()),
                zoom : 19,
                duration : this._reducedMotion() ? 0 : (resume ? 500 : 1200)
            }, resolve));
            if (abort.signal.aborted) {
                return;
            }
            this._message.textContent = "";
            this._isOpen = true;
            this._showSwitch(true);
            this._overlay.classList.add("is-open");
            if (!resume) {
                this._createMinimap();
                this._createTurnMarks();
            }
            // le panneau et les boutons de la carte se rangent, la vue prend toute la place
            map.getTargetElement().classList.add("gpf-immersive-open");
            this._cornerDock.prepend(this._switch);
            this._resize();
            this._resizeObserver = new ResizeObserver(() => this._resize());
            this._resizeObserver.observe(this._stage);
            this._step(this._current);
            this._playButton.focus();
            this.dispatchEvent("routeimmersive:open");
            if (!resume && !this._reducedMotion()) {
                this._play();
            }
        } catch (error) {
            if (error.name !== "AbortError") {
                logger.error(error);
                this._message.textContent = `Vue immersive indisponible : ${error.message}`;
            }
        } finally {
            this._openButton.disabled = false;
            if (this._abort === abort) {
                this._abort = null;
            }
        }
    }

    /** Revient à la carte, à l'endroit atteint ; la position de lecture est conservée. */
    close () {
        if (!this._isOpen) {
            return;
        }
        this._pause();
        this._look(false);
        this._isOpen = false;
        this._overlay.classList.remove("is-open");
        this._resizeObserver.disconnect();
        this.getMap().getTargetElement().classList.remove("gpf-immersive-open");
        this._dock();

        const map = this.getMap();
        const position = fromLonLat(this._trip.frames[this._current].point.coord, map.getView().getProjection());
        if (!this._here) {
            const dot = document.createElement("div");
            dot.className = "gpf-route-immersive__here";
            dot.title = "Position atteinte en vue immersive";
            this._here = new Overlay({ element : dot, positioning : "center-center", stopEvent : false });
        }
        map.addOverlay(this._here);
        this._here.setPosition(position);
        map.getView().animate({ center : position, zoom : 17, duration : this._reducedMotion() ? 0 : 500 });
        this._showSwitch(false);
        this._closeButton.focus();
        this.dispatchEvent("routeimmersive:close");
    }

    /**
     * Indique la vue active sur la bascule.
     * @param {Boolean} immersive - vue immersive affichée
     * @private
     */
    _showSwitch (immersive) {
        this._closeButton.setAttribute("aria-pressed", String(!immersive));
        this._openButton.setAttribute("aria-pressed", String(immersive));
        if (immersive && this._here) {
            this.getMap().removeOverlay(this._here);
        }
    }

    /** Panneau de calcul du widget Route. @private */
    _panel () {
        const route = this.options.route.element;
        return route ? route.querySelector("[id^=\"GProutePanel-\"]") : null;
    }

    /** Remet la bascule à sa place dans le panneau, sous « Arrivée ». @private */
    _dock () {
        const panel = this._panel();
        const stages = panel && panel.querySelector("[id^=\"GProuteResultsStages-\"]");
        if (stages) {
            stages.after(this._switch);
        } else {
            this.element.appendChild(this._switch);
        }
    }

    // ################################################################### //
    // ##################### private methods ############################# //
    // ################################################################### //

    /** @private */
    _bindElements () {
        // habillage du panneau d'itinéraire (thème Classic)
        if (this.options.route.element) {
            this.options.route.element.classList.add("gpf-route--immersive");
        }

        this._openButton.addEventListener("click", () => this.open());
        this._closeButton.addEventListener("click", () => this.close());
        this._playButton.addEventListener("click", () => this._playing ? this._pause() : this._play());
        this._previousButton.addEventListener("click", () => this._step(this._current - 1));
        this._nextButton.addEventListener("click", () => this._step(this._current + 1));
        this._progress.addEventListener("input", () => this._step(Number(this._progress.value)));
        this._lookButton.addEventListener("click", () => this._look(this._viewerContainer.hidden));
        this._exportButton.addEventListener("click", () => this._startExport());
        this._exportCancel.addEventListener("click", () => this._endExport());
        this._overlay.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                this.close();
            }
        });
        this._exportButton.hidden = !this.options.videoExport || typeof window === "undefined" || !window.MediaRecorder;
    }

    /** Un seul panneau ouvert à la fois : itinéraire ou gestionnaire de couches. @private */
    _closeOtherPanel (e) {
        const layers = "button[id^=\"GPshowLayersListPicto\"]";
        const route = "[id^=\"GProute-\"] > button";
        const button = e.target.closest(`${layers}, ${route}`);
        if (!button) {
            return;
        }
        const other = this.getMap().getTargetElement().querySelector(button.matches(layers) ? route : layers);
        if (other && other.getAttribute("aria-pressed") === "true") {
            other.click();
        }
    }

    /** Pose un repère cliquable à chaque changement de direction. @private */
    _createTurnMarks () {
        const { points, frames } = this._trip;
        const last = Math.max(1, frames.length - 1);
        const marks = allTurns(points).map((turn) => {
            let index = frames.findIndex((frame) => frame.point.at >= turn.at);
            index = index < 0 ? last : index;
            const mark = document.createElement("button");
            mark.type = "button";
            mark.className = `gpf-route-immersive__turn gpf-route-immersive__turn--${turn.side}`;
            mark.title = `À ${turn.side} à ${Math.round(turn.at / 10) * 10} m du départ`;
            mark.setAttribute("aria-label", mark.title);
            mark.style.setProperty("--at", String(index / last));
            // on se place un peu avant le virage
            mark.addEventListener("click", () => this._step(index - 2));
            return mark;
        });
        this._turnMarks.replaceChildren(...marks);
    }

    /** @private */
    _reducedMotion () {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }

    /** @private */
    _onRouteComputed () {
        this._reset(true);
    }

    /** @private */
    _reset (available) {
        this.close();
        if (this._abort) {
            this._abort.abort();
            this._abort = null;
        }
        if (this._trip) {
            this._trip.buffer.close();
            this._trip = null;
        }
        this._current = 0;
        if (this._here && this.getMap()) {
            this.getMap().removeOverlay(this._here);
        }
        this._message.textContent = "";
        this._openButton.disabled = false;
        this._switch.remove();
        if (available) {
            this._showSwitch(false);
            this._dock();
        }
    }

    /** Recherche et choisit les photos de l'itinéraire. @private */
    async _prepare (line, transport, signal) {
        const endpoint = this.options.endpoint.replace(/\/+$/, "");
        const points = PhotoSelection.sample(line);
        this._message.textContent = "Recherche des photos Panoramax…";
        const photos = await fetchPhotos(endpoint, points, signal);
        const profile = transport === "Voiture" ? "car" : "pedestrian";
        const frames = PhotoSelection.choose(points, PhotoSelection.candidates(points, photos, profile));
        const ids = frames.filter((frame) => frame.photo).map((frame) => frame.photo.id);
        if (!ids.length) {
            this._message.textContent = "Aucune photo Panoramax exploitable le long de cet itinéraire.";
            return;
        }
        this._message.textContent = "Préparation des images…";
        const metadata = await fetchMetadata(endpoint, ids, signal);
        frames.forEach((frame) => {
            if (frame.photo && !metadata.has(frame.photo.id)) {
                frame.photo = null;
            }
        });
        this._trip = { points : points, frames : frames, metadata : metadata, buffer : createBuffer(frames, metadata) };
        this._current = 0;
        this._progress.max = String(frames.length - 1);
    }

    /** @private */
    _createMinimap () {
        const route = new VectorSource({
            features : [new Feature(new LineString(this._trip.frames.map((frame) => fromLonLat(frame.point.coord))))]
        });
        this._marker = new Feature(new Point(fromLonLat(this._trip.frames[0].point.coord)));
        this._marker.setStyle(new Style({
            image : new Circle({
                radius : 7,
                fill : new Fill({ color : "#e1000f" }),
                stroke : new Stroke({ color : "#fff", width : 3 })
            })
        }));
        if (this._minimap) {
            this._minimap.setTarget(null);
        }
        this._minimap = new Map({
            target : this._minimapContainer,
            controls : [],
            interactions : [],
            layers : [
                new TileLayer({ source : new XYZ({ url : ORTHO, maxZoom : 19, crossOrigin : "anonymous" }) }),
                new VectorLayer({ source : route, style : new Style({ stroke : new Stroke({ color : "#ffb000", width : 4 }) }) }),
                new VectorLayer({ source : new VectorSource({ features : [this._marker] }) })
            ],
            view : new View({ center : fromLonLat(this._trip.frames[0].point.coord), zoom : 17 })
        });
        this._minimap.on("singleclick", (e) => this._goTo(e.coordinate));
    }

    /** @private */
    _resize () {
        if (!this._trip) {
            return;
        }
        const ratio = window.devicePixelRatio || 1;
        const width = Math.round(Math.min(1440, Math.max(320, this._stage.clientWidth * ratio)));
        const height = Math.round(width * (this._stage.clientHeight || 1) / (this._stage.clientWidth || 1));
        this._setSize(width, height);
        this._render();
    }

    /** @private */
    _setSize (width, height) {
        this._canvas.width = width;
        this._canvas.height = height;
        this._trip.buffer.resize([width, height]);
    }

    /** @private */
    _render () {
        const { frames } = this._trip;
        const frame = frames[this._current];
        const next = frames[this._current + 1];
        const ratio = this._progressRatio;
        const from = fromLonLat(frame.point.coord);
        const to = next ? fromLonLat(next.point.coord) : from;
        const position = [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
        this._marker.getGeometry().setCoordinates(position);
        this._minimap.getView().setCenter(position);
        this._progress.value = String(this._current);

        paintFrame(this._canvas.getContext("2d"), this._trip, this._current, ratio);
        const date = frame.photo ? ` · ${new Date(frame.photo.time).toLocaleDateString("fr-FR")}` : "";
        const info = `${Math.round(frame.point.at)} m · photo ${this._current + 1}/${frames.length}${date}`;
        if (this._info.textContent !== info) {
            this._info.textContent = info;
        }
    }

    /** Affiche une photo précise, dès qu'elle est prête. @private */
    _step (index) {
        this._pause();
        // en 360°, avancer ou reculer le long du trajet ne fait pas quitter la visionneuse
        const looking = !this._viewerContainer.hidden;
        const { frames, buffer } = this._trip;
        this._current = Math.max(0, Math.min(frames.length - 1, index));
        this._progressRatio = 0;
        buffer.seek(this._current);
        const shown = this._current;
        const paint = () => {
            if (this._playing || shown !== this._current || !this._trip || !this._isOpen) {
                return;
            }
            this._render();
            if (frames[shown].photo && !buffer.get(shown) && !buffer.failed(shown)) {
                setTimeout(paint, 100);
            }
        };
        paint();
        this._look(looking);
    }

    /** Se place à l'endroit du tracé désigné sur la mini-carte, en 360°. @private */
    _goTo (coordinate) {
        let nearest = 0;
        let best = Infinity;
        this._trip.frames.forEach((frame, i) => {
            const [x, y] = fromLonLat(frame.point.coord);
            const distance = Math.hypot(x - coordinate[0], y - coordinate[1]);
            if (distance < best) {
                best = distance;
                nearest = i;
            }
        });
        this._step(nearest);
        this._look(true);
    }

    /** @private */
    _play () {
        this._look(false);
        if (this._current >= this._trip.frames.length - 1) {
            this._current = 0;
        }
        this._progressRatio = 0;
        this._trip.buffer.seek(this._current);
        this._playing = true;
        this._waiting = true;
        this._playButton.classList.add("is-playing");
        this._playButton.setAttribute("aria-label", "Pause");
        this._lastTime = performance.now();
        cancelAnimationFrame(this._request);
        this._request = requestAnimationFrame((time) => this._tick(time));
    }

    /** @private */
    _pause () {
        const wasPlaying = this._playing;
        this._playing = false;
        cancelAnimationFrame(this._request);
        this._playButton.classList.remove("is-playing");
        this._playButton.setAttribute("aria-label", "Lecture");
        if (wasPlaying) {
            // revenir à une image nette, sans fondu en cours
            this._progressRatio = 0;
            this._render();
        }
    }

    /** @private */
    _tick (time) {
        if (!this._playing) {
            return;
        }
        this._request = requestAnimationFrame((next) => this._tick(next));
        const elapsed = Math.min(0.1, Math.max(0, (time - this._lastTime) / 1000));
        this._lastTime = time;
        const { frames, buffer } = this._trip;
        if (this._waiting) {
            const needed = Math.min(START_BUFFER, frames.length - this._current);
            buffer.pace(4);
            if (buffer.ready() < needed) {
                this._info.textContent = `Mise en mémoire… ${buffer.ready()}/${needed}`;
                return;
            }
            this._waiting = false;
            // en lecture, moins d'images préparées à la fois : chacune retarde l'affichage
            buffer.pace(2);
        }
        const frame = frames[this._current];
        const next = frames[this._current + 1];
        const span = Math.max(10, next ? next.point.at - frame.point.at : 10);
        this._progressRatio += elapsed * Number(this._speed.value) / span;
        if (this._progressRatio >= 1) {
            if (!next) {
                this._progressRatio = 0;
                this._pause();
                return;
            }
            if (next.photo && !buffer.get(this._current + 1) && !buffer.failed(this._current + 1)) {
                this._progressRatio = 1;
                this._waiting = true;
                return;
            }
            this._current++;
            this._progressRatio = 0;
            buffer.seek(this._current);
        }
        this._render();
    }

    /** Bascule entre la vidéo et la visionneuse 360° de Panoramax, si elle est chargée. @private */
    _look (on) {
        const frame = this._trip && this._trip.frames[this._current];
        const available = !!window.customElements.get("pnx-photo-viewer") && !!frame && !!frame.photo;
        const active = on && available;
        this._lookButton.hidden = !window.customElements.get("pnx-photo-viewer");
        this._lookButton.setAttribute("aria-pressed", String(active));
        this._viewerContainer.hidden = !active;
        clearTimeout(this._reveal);
        this._lookLoading.hidden = !active;
        // la visionneuse reste transparente, l'image courante visible, tant qu'elle n'est pas prête
        this._viewerContainer.classList.toggle("is-loading", active);
        if (!active) {
            return;
        }
        this._pause();
        if (!this._viewer) {
            this._viewer = document.createElement("pnx-photo-viewer");
            this._viewer.setAttribute("endpoint", this.options.endpoint);
            this._viewer.setAttribute("widgets", "false");
            this._viewer.setAttribute("url-parameters", "false");
            this._viewerContainer.appendChild(this._viewer);
        }
        const viewer = this._viewer;
        const { sequence, id, heading, is360 } = frame.photo;
        const begun = Date.now();
        const ready = () => {
            this._lookLoading.hidden = true;
            this._viewerContainer.classList.remove("is-loading");
        };
        // au pire, on montre la visionneuse au bout de 15 s
        this._reveal = setTimeout(ready, 15000);
        const show = () => {
            if (this._viewerContainer.hidden || Date.now() - begun > 15000) {
                return;
            }
            if (!viewer.psv || typeof viewer.select !== "function") {
                setTimeout(show, 100);
                return;
            }
            viewer.select(sequence, id);
            const orient = () => {
                const meta = viewer.psv.getPictureMetadata && viewer.psv.getPictureMetadata();
                if (meta && meta.id === id) {
                    if (is360) {
                        const yaw = ((frame.point.heading - heading + 360) % 360) * Math.PI / 180;
                        viewer.psv.rotate({ yaw : yaw, pitch : 0 });
                    }
                    // le temps que la photo s'affiche à la place du fond blanc
                    clearTimeout(this._reveal);
                    this._reveal = setTimeout(ready, 1200);
                } else if (!this._viewerContainer.hidden && Date.now() - begun < 15000) {
                    setTimeout(orient, 100);
                }
            };
            orient();
        };
        show();
    }

    /** Lance la génération de la vidéo, qui se poursuit quoi que l'on fasse dans la page. @private */
    _startExport () {
        if (this._export) {
            return;
        }
        const { points, frames, metadata } = this._trip;
        this._exportBar.hidden = false;
        this._exportButton.disabled = true;
        this.getMap().getTargetElement().classList.add("gpf-immersive-exporting");
        window.addEventListener("beforeunload", this._onBeforeUnload);
        this._export = exportVideo({
            points,
            frames,
            metadata,
            speed : Number(this._speed.value),
            onProgress : (percent, seconds, paused) => {
                this._exportProgress.value = percent;
                this._exportPercent.textContent = `${percent} %`;
                this._exportText.textContent = paused ?
                    "Export en pause : revenez sur cet onglet" :
                    `Export de la vidéo en cours, encore ${seconds} s environ`;
            },
            onDone : (blob) => {
                const link = document.createElement("a");
                link.href = URL.createObjectURL(blob);
                link.download = `itineraire-immersif.${blob.type.includes("mp4") ? "mp4" : "webm"}`;
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 60000);
                this._export = null;
                this._endExport();
                this.dispatchEvent({ type : "routeimmersive:export", content : blob });
            }
        });
    }

    /** Retire la barre d'export ; annule l'enregistrement s'il est encore en cours. @private */
    _endExport () {
        if (this._export) {
            this._export.cancel();
            this._export = null;
        }
        this._exportBar.hidden = true;
        this._exportButton.disabled = false;
        window.removeEventListener("beforeunload", this._onBeforeUnload);
        if (this.getMap()) {
            this.getMap().getTargetElement().classList.remove("gpf-immersive-exporting");
        }
    }

};

// Ajoute les méthodes de construction du DOM
Object.assign(RouteImmersive.prototype, RouteImmersiveDOM);

export default RouteImmersive;

// Expose RouteImmersive as ol.control.RouteImmersive (for a build bundle)
if (window.ol && window.ol.control) {
    window.ol.control.RouteImmersive = RouteImmersive;
}
