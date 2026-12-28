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
import { fetchRoads, fetchProfile } from "./RouteServices";
import { coverage, slowdown, namesAlong, writeShare, readShare, positionAt } from "./Trip";
import { toGpx } from "./Gpx";
import { createBuffer } from "./FrameBuffer";
import { paintFrame } from "./Painter";
import { allTurns } from "./Guidance";
import { exportVideo } from "./VideoExport";

var logger = Logger.getLogger("routeimmersive");

const START_BUFFER = 12; // images prêtes avant de (re)partir
const SWIPE = 3; // photos franchies par un balayage, soit une trentaine de mètres
const PROFILE_KEY = "gpf-route-immersive-profile"; // choix « profil déplié », conservé
const NARROW = 576; // largeur d'image (px) sous laquelle le profil est replié d'office
const ORTHO = "https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0" +
    "&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg" +
    "&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}";

/**
 * @classdesc
 * Itinéraire immersif : parcourt en photos Panoramax le trajet calculé par le widget Route,
 * et permet d'en exporter une vidéo. La part du trajet disposant de photos est annoncée dès le calcul.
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
     * @param {Boolean} [options.share=true] - lien de partage dans le fragment de l'adresse, relu à l'ouverture de la page
     * @param {Boolean} [options.gpx=true] - propose le téléchargement de l'itinéraire au format GPX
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
            videoExport : true,
            share : true,
            gpx : true
        }, options);
        this._uid = SelectorID.generate();

        this._analysis = null; // photos, noms et profil du dernier itinéraire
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
            // après l'ajout du contrôle à la carte : le panneau doit exister
            if (this.options.share) {
                setTimeout(() => this._restoreShare(), 0);
            }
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
        if (!this.getMap() || !this._analysis || this._abort) {
            return;
        }
        this._openButton.disabled = true;
        const abort = this._abort = new AbortController();
        try {
            const resume = !!this._trip;
            if (!this._trip) {
                await this._prepare(abort.signal);
            }
            if (abort.signal.aborted || !this._trip) {
                return;
            }
            const map = this.getMap();
            // la première image se prépare pendant le zoom sur le lieu
            if (!resume && this._stage.clientWidth) {
                this._resize();
                this._trip.buffer.seek(this._sharedPosition ? this._indexAt(this._sharedPosition) : this._current);
            }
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
                this._createTimeline();
            }
            // le panneau et les boutons de la carte se rangent, la vue prend toute la place
            map.getTargetElement().classList.add("gpf-immersive-open");
            this._cornerDock.prepend(this._switch);
            this._resize();
            this._resizeObserver = new ResizeObserver(() => this._resize());
            this._resizeObserver.observe(this._stage);
            this._step(this._sharedPosition ? this._indexAt(this._sharedPosition) : this._current);
            this._playButton.focus();
            this.dispatchEvent("routeimmersive:open");
            if (!resume && !this._reducedMotion() && !this._sharedPosition) {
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
        if (this._analysis) {
            this._switch.after(this._summary);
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
        this._progress.addEventListener("input", () => this._step(this._indexAt(Number(this._progress.value))));
        // la bande des tronçons sans photo et le profil positionnent aussi, comme la barre
        [this._gapStrip, this._profileChart.querySelector("svg")].forEach((target) => {
            const seek = (event) => {
                const box = target.getBoundingClientRect();
                const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / (box.width || 1)));
                this._step(this._indexAt(ratio * this._analysis.total));
            };
            target.addEventListener("pointerdown", (event) => {
                target.setPointerCapture(event.pointerId);
                seek(event);
            });
            target.addEventListener("pointermove", (event) => target.hasPointerCapture(event.pointerId) && seek(event));
        });
        this._shareButton.addEventListener("click", () => this._share(this._shareButton, this._trip.frames[this._current].point.at));
        this._shareStart.addEventListener("click", () => this._share(this._shareStart, 0));
        this._shareButton.hidden = !this.options.share;
        this._gpxButton.addEventListener("click", () => this._downloadGpx());
        this._gpxStart.addEventListener("click", () => this._downloadGpx());
        this._gpxButton.hidden = !this.options.gpx;
        this._profileToggle.addEventListener("click", () => {
            const open = this._profile.hidden;
            this._showProfile(open);
            try {
                window.localStorage.setItem(PROFILE_KEY, open ? "open" : "closed");
            } catch (error) {
                // le choix vaudra pour cette visite seulement
            }
        });
        this._lookButton.addEventListener("click", () => this._look(this._viewerContainer.hidden));
        this._exportButton.addEventListener("click", () => this._startExport());
        this._exportCancel.addEventListener("click", () => this._endExport());
        this._overlay.addEventListener("keydown", (e) => this._onKey(e));
        this._bindSwipe();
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

    /** Espace : lecture ou pause ; flèches : photo précédente ou suivante ; Début, Fin ; Échap : carte. @private */
    _onKey (e) {
        const tag = e.target.tagName;
        if (e.key === "Escape") {
            this.close();
            return;
        }
        // la liste des vitesses, les boutons et la visionneuse 360° gardent leur clavier
        if (!this._trip || tag === "SELECT" || this._viewerContainer.contains(e.target) || (e.key === " " && tag === "BUTTON")) {
            return;
        }
        const actions = {
            " " : () => this._playing ? this._pause() : this._play(),
            ArrowLeft : () => this._step(this._current - 1),
            ArrowRight : () => this._step(this._current + 1),
            Home : () => this._step(0),
            End : () => this._step(this._trip.frames.length - 1)
        };
        if (actions[e.key]) {
            e.preventDefault();
            e.stopPropagation();
            actions[e.key]();
        }
    }

    /** Sur l'image : balayage vers la gauche pour avancer, vers la droite pour reculer ; toucher pour lire. @private */
    _bindSwipe () {
        let start = null;
        this._canvas.addEventListener("pointerdown", (e) => {
            start = { x : e.clientX, y : e.clientY };
            // le clavier reste actif après un clic sur l'image
            this._stage.focus({ preventScroll : true });
        });
        this._canvas.addEventListener("pointercancel", () => start = null);
        this._canvas.addEventListener("pointerup", (e) => {
            if (!start || !this._trip) {
                return;
            }
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            start = null;
            if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
                this._step(this._current + (dx < 0 ? SWIPE : -SWIPE));
            } else if (e.pointerType === "touch" && Math.hypot(dx, dy) < 10) {
                this._playing ? this._pause() : this._play();
            }
        });
    }

    /** Photo affichée à une distance donnée du départ. @private */
    _indexAt (at) {
        const { frames } = this._trip;
        let index = 0;
        while (index < frames.length - 1 && frames[index + 1].point.at <= at) {
            index++;
        }
        return index;
    }

    /** Barre de défilement en mètres : repères de direction, tronçons sans photo et profil. @private */
    _createTimeline () {
        const { turns, total, coverage : { gaps } } = this._analysis;
        const length = total || 1;
        this._progress.max = String(Math.round(length));
        this._turnMarks.replaceChildren(...turns.map((turn) => {
            const mark = document.createElement("button");
            mark.type = "button";
            mark.className = `gpf-route-immersive__turn gpf-route-immersive__turn--${turn.side}`;
            mark.title = `À ${turn.side} à ${Math.round(turn.at / 10) * 10} m du départ`;
            mark.setAttribute("aria-label", mark.title);
            mark.style.setProperty("--at", String(turn.at / length));
            // on se place un peu avant le virage
            mark.addEventListener("click", () => this._step(this._indexAt(turn.at - 20)));
            return mark;
        }));
        this._gapStrip.hidden = !gaps.length;
        this._gapStrip.replaceChildren(...gaps.map(({ from, to }) => {
            const gap = document.createElement("span");
            gap.style.left = `${100 * from / length}%`;
            gap.style.width = `${100 * Math.min(to - from, length - from) / length}%`;
            gap.title = `Sans photo sur ${Math.round((to - from) / 10) * 10} m`;
            return gap;
        }));
        const stretches = gaps.map(({ from, to }) => `de ${Math.round(from / 10) * 10} à ${Math.round(Math.min(to, length) / 10) * 10} m`);
        this._gapStrip.setAttribute("aria-label", `Tronçons sans photo : ${stretches.join(", ")}`);
        this._createProfile();
    }

    /** Annonce un message d'état aux lecteurs d'écran ; le même n'est pas répété. @private */
    _tell (message) {
        if (this._status.textContent !== message) {
            this._status.textContent = message;
        }
    }

    /** Profil déplié ? Le dernier choix de l'usager, sinon selon la place disponible. @private */
    _profileChoice () {
        let stored = null;
        try {
            stored = window.localStorage.getItem(PROFILE_KEY);
        } catch (error) {
            // stockage refusé par le navigateur : on s'en tient à la place disponible
        }
        return stored ? stored === "open" : !(this._stage.clientWidth && this._stage.clientWidth < NARROW);
    }

    /** @private */
    _showProfile (open) {
        this._profile.hidden = !open;
        this._profileToggle.setAttribute("aria-expanded", String(open));
    }

    /** Dessine le profil en long sous la barre. @private */
    _createProfile () {
        const profile = this._analysis && this._analysis.profile;
        const shown = !!profile && profile.heights.length > 1;
        this._profileToggle.hidden = !shown;
        if (!shown) {
            this._profile.hidden = true;
            return;
        }
        const { heights, up } = profile;
        const end = heights[heights.length - 1].at || 1;
        const values = heights.map((point) => point.z);
        const low = Math.min(...values);
        const high = Math.max(...values);
        // échelle calée sur le relief, avec au moins 8 m pour ne pas faire une montagne d'un terrain plat
        const range = Math.max(8, high - low);
        // le bas du graphique reste libre pour l'altitude minimale
        const y = (z) => 30 - 26 * (z - low) / range;
        const line = heights.map((point) => `${(1000 * point.at / end).toFixed(1)},${y(point.z).toFixed(1)}`);
        this._profileArea.setAttribute("d", `M0,40 L${line.join(" L")} L1000,40 Z`);
        // l'altitude maximale est écrite à la hauteur du point le plus haut
        this._profileHigh.style.bottom = `${100 * (40 - y(high)) / 40}%`;
        this._profileHigh.textContent = `${Math.round(high)} m`;
        this._profileLow.textContent = `${Math.round(low)} m`;
        this._profileText.textContent = `${Math.round(low)} à ${Math.round(high)} m · montée cumulée ${Math.round(up)} m`;
        this._showProfile(this._profileChoice());
    }

    /** @private */
    _reducedMotion () {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }

    /** @private */
    _onRouteComputed () {
        const position = this._pendingPosition;
        this._reset(true);
        const data = this.options.route.getData();
        const line = PhotoSelection.lineOf(data.results);
        if (line.length < 2) {
            return;
        }
        this._analyse(line, data).then(() => {
            // lien partagé : on ouvre à l'endroit désigné
            if (position) {
                this._pendingPosition = 0;
                this._sharedPosition = position;
                this.open();
            }
        }).catch((error) => this._fail(error));
    }

    /** @private */
    _fail (error) {
        if (error.name !== "AbortError") {
            logger.error(error);
            this._summaryText.textContent = `Photos Panoramax indisponibles : ${error.message}`;
        }
    }

    /**
     * Dès le calcul de l'itinéraire : choix des photos, couverture, noms des voies et profil.
     * @private
     */
    _analyse (line, data) {
        const abort = new AbortController();
        const points = PhotoSelection.sample(line);
        const analysis = this._analysis = {
            abort : abort,
            data : data,
            line : line,
            points : points,
            total : points[points.length - 1].at,
            turns : allTurns(points),
            names : [],
            profile : null,
            frames : null
        };
        this._summaryText.textContent = "Recherche des photos Panoramax…";
        this._contribute.hidden = true;
        this._shareStart.hidden = !this.options.share;
        this._gpxStart.hidden = !this.options.gpx;
        this._dock();

        // noms et profil sont des compléments : leur absence n'empêche rien
        fetchRoads(points, abort.signal).then((roads) => {
            analysis.names = namesAlong(points, roads);
            if (this._trip) {
                this._trip.names = analysis.names;
                if (this._isOpen) {
                    this._render();
                }
            }
        }).catch((error) => error.name === "AbortError" || logger.warn(error.message));
        fetchProfile(points, abort.signal).then((profile) => {
            analysis.profile = profile;
            if (this._trip) {
                this._createProfile();
            }
        }).catch((error) => error.name === "AbortError" || logger.warn(error.message));

        analysis.ready = this._select(analysis);
        // les descriptions des photos sont demandées d'avance : le clic sur « Immersion » n'attend pas
        analysis.ready.then(() => this._metadata(analysis)).catch(() => {});
        return analysis.ready;
    }

    /** Descriptions des photos retenues, demandées une seule fois par itinéraire. @private */
    _metadata (analysis) {
        if (!analysis.metadata) {
            const endpoint = this.options.endpoint.replace(/\/+$/, "");
            const ids = analysis.frames.filter((frame) => frame.photo).map((frame) => frame.photo.id);
            analysis.metadata = fetchMetadata(endpoint, ids, analysis.abort.signal).catch((error) => {
                analysis.metadata = null;
                throw error;
            });
        }
        return analysis.metadata;
    }

    /** Choisit les photos et annonce la couverture. @private */
    async _select (analysis) {
        const endpoint = this.options.endpoint.replace(/\/+$/, "");
        const { points, total, data } = analysis;
        const photos = await fetchPhotos(endpoint, points, analysis.abort.signal);
        const profile = data.transport === "Voiture" ? "car" : "pedestrian";
        analysis.candidates = PhotoSelection.candidates(points, photos, profile);
        analysis.frames = PhotoSelection.choose(points, analysis.candidates);
        analysis.coverage = coverage(analysis.frames, total);
        this._announce(analysis);
    }

    /**
     * Un serveur de photos est saturé : la suite du trajet reprend les photos hébergées ailleurs, là où il
     * y en a. Les photos d'une séquence viennent toutes du même serveur.
     * @private
     */
    async _fallback () {
        const trip = this._trip;
        const analysis = this._analysis;
        if (!trip || !analysis.candidates || this._switching) {
            return;
        }
        const busy = [...trip.buffer.busy()].sort().join();
        if (busy === trip.busy) {
            return;
        }
        this._switching = true;
        trip.busy = busy;
        try {
            const host = (id) => new URL(trip.metadata.get(id).url, window.location.href).host;
            // un représentant par séquence dont le serveur n'est pas encore connu
            const sequences = new window.Map();
            const unknown = new window.Map();
            trip.frames.forEach(({ photo }) => photo && sequences.set(photo.sequence, host(photo.id)));
            analysis.candidates.forEach((states) => states.forEach(({ photo }) => {
                if (!sequences.has(photo.sequence)) {
                    unknown.set(photo.sequence, photo.id);
                }
            }));
            const endpoint = this.options.endpoint.replace(/\/+$/, "");
            (await fetchMetadata(endpoint, [...unknown.values()], analysis.abort.signal)).forEach((meta, id) => trip.metadata.set(id, meta));
            unknown.forEach((id, sequence) => trip.metadata.has(id) && sequences.set(sequence, host(id)));
            const hosts = trip.buffer.busy();
            const list = PhotoSelection.avoid(analysis.candidates, (photo) => hosts.has(sequences.get(photo.sequence)));
            const chosen = PhotoSelection.choose(analysis.points, list);
            const missing = chosen.filter((frame) => frame.photo && !trip.metadata.has(frame.photo.id)).map((frame) => frame.photo.id);
            (await fetchMetadata(endpoint, missing, analysis.abort.signal)).forEach((meta, id) => trip.metadata.set(id, meta));
            if (this._trip !== trip) {
                return;
            }
            // ce qui est déjà prêt reste en place, le reste est remplacé
            const from = this._current + trip.buffer.ready();
            if (from >= trip.frames.length) {
                return;
            }
            const cut = trip.frames[from].point.at;
            const start = analysis.points.findIndex((point) => point.at >= cut);
            const tail = PhotoSelection.choose(analysis.points.slice(start), list.slice(start))
                .map((frame) => frame.photo && !trip.metadata.has(frame.photo.id) ? { photo : null, point : frame.point } : frame);
            if (tail.some((frame, i) => frame.photo?.id !== trip.frames[from + i]?.photo?.id)) {
                trip.frames = trip.frames.slice(0, from).concat(tail);
                trip.switched = true;
                trip.buffer.replace(trip.frames, from);
                this._progress.value = String(Math.round(trip.frames[this._current].point.at));
                this._paintWhenReady();
            }
        } catch (error) {
            if (error.name !== "AbortError") {
                logger.warn(error.message);
            }
        } finally {
            this._switching = false;
        }
        // un autre serveur a pu refuser entre-temps
        if (this._trip === trip && [...trip.buffer.busy()].sort().join() !== trip.busy) {
            this._fallback();
        }
    }

    /** Affiche la couverture dans le panneau, et les tronçons sans photo sur la carte. @private */
    _announce (analysis) {
        const { percent, gaps } = analysis.coverage;
        const found = analysis.frames.some((frame) => frame.photo);
        this._summaryText.textContent = !found ? "Aucune photo Panoramax le long de cet itinéraire." :
            !gaps.length ? "Photos Panoramax sur tout le trajet." :
                `Photos Panoramax sur ${percent} % du trajet. Les tronçons sans photo sont en pointillés orange.`;
        this._contribute.hidden = !gaps.length;
        this._summaryText.classList.toggle("is-warning", !found || !!gaps.length);
        this._openButton.disabled = !found;
        if (this._gapLayer) {
            this._gapLayer.setMap(null);
        }
        const projection = this.getMap().getView().getProjection();
        const features = gaps.map(({ from, to }) => new Feature(new LineString(analysis.points
            // un point de plus de chaque côté, pour rejoindre les tronçons couverts
            .filter((point) => point.at >= from - PhotoSelection.STEP && point.at <= to)
            .map((point) => fromLonLat(point.coord, projection)))));
        this._gapLayer = new VectorLayer({
            source : new VectorSource({ features : features }),
            style : [
                new Style({ stroke : new Stroke({ color : "#fff", width : 7 }) }),
                new Style({ stroke : new Stroke({ color : "#b34000", width : 4, lineDash : [2, 8] }) })
            ]
        });
        this._gapLayer.setMap(this.getMap());
    }

    /** Télécharge l'itinéraire calculé, avec ses altitudes si elles sont connues. @private */
    _downloadGpx () {
        const { line, profile, data } = this._analysis;
        const name = data.transport === "Voiture" ? "Itinéraire en voiture" : "Itinéraire à pied";
        const url = URL.createObjectURL(new Blob([toGpx(line, profile && profile.heights, name)], { type : "application/gpx+xml" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "itineraire.gpx";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /** Copie l'adresse qui rouvre ce trajet à la position donnée. @private */
    _share (button, position) {
        const data = this.options.route.getData();
        const url = new URL(window.location.href);
        url.hash = writeShare(url.hash, Object.assign({ position : position }, data));
        const label = button.querySelector("span:last-child");
        const before = label.textContent;
        const confirm = (text) => {
            this._tell(text);
            label.textContent = text;
            setTimeout(() => label.textContent = before, 2000);
        };
        const fallback = () => window.prompt("Lien à copier", url.href);
        if (navigator.clipboard) {
            navigator.clipboard.writeText(url.href).then(() => confirm("Lien copié"), fallback);
        } else {
            fallback();
        }
    }

    /** Recalcule l'itinéraire désigné par le lien de partage. @private */
    _restoreShare () {
        const shared = readShare(window.location.hash);
        const route = this.options.route;
        if (!shared || !this.getMap() || this._restored) {
            return;
        }
        this._restored = true;
        const last = shared.points.length - 1;
        // le widget numérote départ, étapes puis arrivée : l'arrivée reste en dernier
        const points = route.getData().points.map((point, i, all) =>
            i === all.length - 1 ? shared.points[last] : i < last ? shared.points[i] : null);
        const button = route.element.querySelector("[id^=\"GProute-\"] > button");
        if (button && button.getAttribute("aria-pressed") !== "true") {
            button.click();
        }
        this._pendingPosition = shared.position;
        const settings = { transport : shared.transport, computation : shared.computation, exclusions : [] };
        route.setData(Object.assign({ points : points, results : null }, settings));
        route.onRouteComputationSubmit(settings);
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
        if (this._analysis) {
            this._analysis.abort.abort();
            this._analysis = null;
        }
        if (this._gapLayer) {
            this._gapLayer.setMap(null);
            this._gapLayer = null;
        }
        this._summary.remove();
        this._sharedPosition = 0;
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

    /** Prépare les images des photos choisies à l'analyse. @private */
    async _prepare (signal) {
        const analysis = this._analysis;
        this._message.textContent = "Préparation des images…";
        // une première recherche en échec est relancée
        await analysis.ready.catch(() => analysis.ready = this._select(analysis));
        const frames = analysis.frames.map((frame) => Object.assign({}, frame));
        if (!frames.some((frame) => frame.photo)) {
            this._message.textContent = "Aucune photo Panoramax exploitable le long de cet itinéraire.";
            return;
        }
        const metadata = await this._metadata(analysis);
        signal.throwIfAborted();
        frames.forEach((frame) => {
            if (frame.photo && !metadata.has(frame.photo.id)) {
                frame.photo = null;
            }
        });
        this._trip = { points : analysis.points, frames : frames, metadata : metadata, names : analysis.names,
            buffer : createBuffer(frames, metadata, () => this._fallback()) };
        this._current = 0;
    }

    /** @private */
    _createMinimap () {
        const route = new VectorSource({
            // tout l'itinéraire : les images seules couperaient droit dans les tronçons sans photo
            features : [new Feature(new LineString(this._trip.points.map((point) => fromLonLat(point.coord))))]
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
        // changer de taille efface le canevas : on redessine aussitôt
        if (this._isOpen) {
            this._render();
        }
        this._paintWhenReady();
    }

    /** @private */
    _setSize (width, height) {
        this._canvas.width = width;
        this._canvas.height = height;
        // profil déplié : on prépare aussi la hauteur qu'il occupe, pour que le replier ne recharge rien
        const shown = this._profile.offsetHeight;
        const spare = shown ? Math.round((shown + 4) * width / (this._stage.clientWidth || width)) : 0;
        this._trip.buffer.resize([width, height + spare]);
    }

    /** @private */
    _render () {
        const { frames } = this._trip;
        const frame = frames[this._current];
        const next = frames[this._current + 1];
        const ratio = this._progressRatio;
        const at = frame.point.at + (next ? (next.point.at - frame.point.at) * ratio : 0);
        const position = fromLonLat(positionAt(this._trip.points, at));
        this._marker.getGeometry().setCoordinates(position);
        this._minimap.getView().setCenter(position);
        this._progress.value = String(Math.round(at));
        this._progress.setAttribute("aria-valuetext", `${Math.round(at)} mètres`);
        this._profileCursor.setAttribute("x1", String(1000 * at / (this._analysis.total || 1)));
        this._profileCursor.setAttribute("x2", this._profileCursor.getAttribute("x1"));

        paintFrame(this._canvas.getContext("2d"), this._trip, this._current, ratio, {
            scale : this._canvas.width / (this._canvas.clientWidth || this._canvas.width),
            still : this._reducedMotion()
        });
        const { buffer } = this._trip;
        const loading = frame.photo && !buffer.get(this._current) && !buffer.failed(this._current);
        const blocked = buffer.blocked() && (loading || (this._playing && this._waiting));
        this._photoLoading.hidden = !((loading || blocked) && this._viewerContainer.hidden);
        const wait = blocked ? "Le serveur de photos est saturé, nouvel essai dans quelques secondes…" : "Chargement de la photo…";
        if (this._photoLoading.lastChild.textContent !== wait) {
            this._photoLoading.lastChild.textContent = wait;
        }
        const date = frame.photo ? ` · ${new Date(frame.photo.time).toLocaleDateString("fr-FR")}` : "";
        const switched = this._trip.switched ? " · serveur saturé, photos d'autres serveurs" : "";
        // l'état des photos ne remplace ou n'efface que ses propres annonces
        let state = null;
        if (blocked) {
            state = wait;
        } else if (frame.photo && buffer.failed(this._current)) {
            state = "Photo indisponible";
        } else if (buffer.get(this._current)) {
            state = this._trip.switched ? "Serveur saturé : photos d'autres serveurs" : "";
        }
        if (state !== null && state !== this._photoState) {
            if (state || this._status.textContent === this._photoState || this._status.textContent.startsWith("Mise en mémoire")) {
                this._tell(state);
            }
            this._photoState = state;
        }
        const info = `${Math.round(frame.point.at)} m · photo ${this._current + 1}/${frames.length}${date}${switched}`;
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
        this._paintWhenReady();
        this._look(looking);
    }

    /** Dessine l'image courante, puis recommence tant que sa photo n'est pas arrivée. @private */
    _paintWhenReady () {
        clearTimeout(this._repaint);
        // en lecture, l'animation s'en charge
        if (this._playing || !this._trip || !this._isOpen) {
            return;
        }
        this._render();
        const { frames, buffer } = this._trip;
        if (frames[this._current].photo && !buffer.get(this._current) && !buffer.failed(this._current)) {
            this._repaint = setTimeout(() => this._paintWhenReady(), 100);
        }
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
            // serveur saturé : on repart dès qu'on a quelques images, sans attendre une réserve complète
            const needed = Math.min(buffer.busy().size ? 2 : START_BUFFER, frames.length - this._current);
            buffer.pace(4);
            if (buffer.ready() < needed) {
                // la photo courante s'affiche dès qu'elle arrive, sans attendre les suivantes
                this._render();
                this._info.textContent = `Mise en mémoire… ${buffer.ready()}/${needed}`;
                if (!buffer.blocked()) {
                    this._tell("Mise en mémoire des photos…");
                }
                return;
            }
            this._waiting = false;
            // en lecture, moins d'images préparées à la fois : chacune retarde l'affichage
            buffer.pace(2);
        }
        const frame = frames[this._current];
        const next = frames[this._current + 1];
        const span = Math.max(10, next ? next.point.at - frame.point.at : 10);
        // on ralentit là où il faut regarder : aux changements de direction
        const slow = slowdown(this._analysis.turns, frame.point.at + span * this._progressRatio);
        this._progressRatio += elapsed * Number(this._speed.value) * slow / span;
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
        const { points, frames, metadata, names } = this._trip;
        this._exportBar.hidden = false;
        this._tell("Export de la vidéo lancé");
        this._exportButton.disabled = true;
        this.getMap().getTargetElement().classList.add("gpf-immersive-exporting");
        window.addEventListener("beforeunload", this._onBeforeUnload);
        this._export = exportVideo({
            points,
            frames,
            metadata,
            names,
            turns : this._analysis.turns,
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
                this._tell("Vidéo prête, téléchargement lancé");
                this.dispatchEvent({ type : "routeimmersive:export", content : blob });
            }
        });
    }

    /** Retire la barre d'export ; annule l'enregistrement s'il est encore en cours. @private */
    _endExport () {
        if (this._export) {
            this._export.cancel();
            this._export = null;
            this._tell("Export de la vidéo annulé");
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
