const button = (id, label, classes, text) => {
    const element = document.createElement("button");
    element.type = "button";
    element.id = id;
    element.className = `gpf-btn fr-btn fr-btn--sm ${classes}`;
    element.setAttribute("aria-label", label);
    element.title = label;
    element.textContent = text;
    return element;
};

/** Ajoute une icône (dessinée en CSS) à un bouton ; le texte, s'il y en a, la suit. */
const withIcon = (node, name) => {
    const icon = document.createElement("span");
    icon.className = `gpf-route-immersive__icon gpf-route-immersive__icon--${name}`;
    icon.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = node.textContent;
    node.replaceChildren(icon, label);
    node.classList.add("gpf-route-immersive__button");
    return node;
};

const element = (tag, className) => {
    const node = document.createElement(tag);
    node.className = className;
    return node;
};

var RouteImmersiveDOM = {

    /**
     * Add uuid to the tag ID
     * @param {String} id - id selector
     * @returns {String} uid - id selector with an unique id
     */
    _addUID : function (id) {
        return (this._uid) ? id + "-" + this._uid : id;
    },

    /**
     * Construit le bouton d'ouverture et la vue immersive.
     * @returns {HTMLElement} DOM element
     */
    _createMainContainerElement : function () {
        const container = element("div", "GPwidget gpf-route-immersive");
        container.id = this._addUID("GProuteImmersive");

        this._message = element("p", "gpf-route-immersive__message");
        this._message.setAttribute("role", "status");

        const overlay = element("section", "gpf-route-immersive__overlay");
        overlay.id = this._addUID("GProuteImmersiveView");
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-label", "Itinéraire immersif");
        this._overlay = overlay;

        const header = element("header", "gpf-route-immersive__header");
        const title = element("h2", "gpf-route-immersive__title");
        title.textContent = "Itinéraire immersif";
        this._info = element("p", "gpf-route-immersive__info");
        const heading = element("div", "gpf-route-immersive__heading");
        heading.append(title, this._info);
        header.append(heading);

        const stage = element("div", "gpf-route-immersive__stage");
        this._stage = stage;
        this._canvas = element("canvas", "gpf-route-immersive__screen");
        this._canvas.setAttribute("role", "img");
        this._canvas.setAttribute("aria-label", "Vue de la rue le long de l'itinéraire");
        this._viewerContainer = element("div", "gpf-route-immersive__viewer");
        this._viewerContainer.hidden = true;
        this._minimapContainer = element("div", "gpf-route-immersive__minimap");
        this._minimapContainer.title = "Cliquer sur le tracé pour s'y placer en 360°";
        // en bas à droite : la bascule (en immersion) au-dessus de la mini-carte
        this._cornerDock = element("div", "gpf-route-immersive__dock");
        this._cornerDock.appendChild(this._minimapContainer);
        // patience pendant le chargement de la visionneuse 360°, par-dessus l'image courante
        this._lookLoading = element("div", "gpf-route-immersive__loading");
        this._lookLoading.setAttribute("role", "status");
        this._lookLoading.hidden = true;
        const spinner = element("span", "gpf-route-immersive__spinner");
        spinner.setAttribute("aria-hidden", "true");
        const wait = document.createElement("span");
        wait.textContent = "Chargement de la vue à 360°…";
        this._lookLoading.append(spinner, wait);
        stage.append(this._canvas, this._viewerContainer, this._cornerDock, this._lookLoading);

        const toolbar = element("div", "gpf-route-immersive__toolbar");
        this._previousButton = button(this._addUID("GProuteImmersivePrevious"), "Photo précédente", "fr-btn--tertiary", "");
        withIcon(this._previousButton, "previous");
        this._playButton = button(this._addUID("GProuteImmersivePlay"), "Lecture", "", "");
        withIcon(this._playButton, "play");
        this._nextButton = button(this._addUID("GProuteImmersiveNext"), "Photo suivante", "fr-btn--tertiary", "");
        withIcon(this._nextButton, "next");

        this._progress = element("input", "gpf-route-immersive__progress");
        this._progress.type = "range";
        this._progress.min = "0";
        this._progress.value = "0";
        this._progress.setAttribute("aria-label", "Avancement sur l'itinéraire");

        const speedLabel = element("label", "gpf-route-immersive__speed");
        speedLabel.textContent = "Vitesse";
        this._speed = element("select", "fr-select");
        this._speed.id = this._addUID("GProuteImmersiveSpeed");
        speedLabel.htmlFor = this._speed.id;
        [["Lente", 10], ["Normale", 16], ["Rapide", 35]].forEach(([text, value]) => {
            const option = document.createElement("option");
            option.value = String(value);
            option.textContent = text;
            option.selected = value === this.options.speed;
            this._speed.appendChild(option);
        });
        speedLabel.appendChild(this._speed);

        this._lookButton = button(this._addUID("GProuteImmersiveLook"), "Regarder autour (360°)", "fr-btn--tertiary", "360°");
        withIcon(this._lookButton, "look");
        this._lookButton.setAttribute("aria-pressed", "false");
        this._exportButton = button(this._addUID("GProuteImmersiveExport"), "Exporter la vidéo", "fr-btn--tertiary", "Exporter");
        withIcon(this._exportButton, "export");

        const transport = element("div", "gpf-route-immersive__group");
        transport.append(this._previousButton, this._playButton, this._nextButton);
        const actions = element("div", "gpf-route-immersive__group gpf-route-immersive__actions");
        actions.append(speedLabel, this._lookButton, this._exportButton);
        // barre de défilement et ses repères de changement de direction
        const timeline = element("div", "gpf-route-immersive__timeline");
        this._turnMarks = element("div", "gpf-route-immersive__turns");
        timeline.append(this._turnMarks, this._progress);
        toolbar.append(timeline, transport, actions);
        overlay.append(header, stage, toolbar);
        // une seule bascule : dans le panneau sous « Arrivée », au-dessus de la mini-carte en immersion
        const views = this._createViewSwitch("GProuteImmersiveViews");
        this._closeButton = views.map;
        this._openButton = views.immersive;
        this._switch = views.element;

        // barre de l'export en arrière-plan, en bas de la carte
        this._exportBar = element("div", "gpf-route-immersive__export");
        this._exportBar.hidden = true;
        this._exportText = element("p", "gpf-route-immersive__export-text");
        this._exportText.setAttribute("aria-live", "off");
        this._exportProgress = element("progress", "gpf-route-immersive__export-progress");
        this._exportProgress.max = 100;
        this._exportProgress.setAttribute("aria-label", "Génération de la vidéo");
        this._exportCancel = button(this._addUID("GProuteImmersiveExportCancel"), "Annuler l'export vidéo", "fr-btn--tertiary", "Annuler");
        this._exportPercent = element("strong", "gpf-route-immersive__export-percent");
        const icon = element("span", "gpf-route-immersive__icon gpf-route-immersive__icon--export");
        icon.setAttribute("aria-hidden", "true");
        const body = element("div", "gpf-route-immersive__export-body");
        body.append(this._exportText, this._exportProgress);
        this._exportBar.append(icon, body, this._exportPercent, this._exportCancel);

        container.append(this._message, overlay, this._exportBar);
        return container;
    },

    /**
     * Bascule « Carte / Immersion ».
     * @param {String} id - préfixe des identifiants
     * @returns {Object} {element, map, immersive}
     */
    _createViewSwitch : function (id) {
        const group = element("div", "gpf-route-immersive__switch");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", "Affichage");
        const map = button(this._addUID(`${id}Map`), "Carte", "fr-btn--tertiary-no-outline", "Carte");
        const immersive = button(this._addUID(`${id}Street`), "Immersion", "fr-btn--tertiary-no-outline", "Immersion");
        withIcon(map, "map");
        withIcon(immersive, "street");
        group.append(map, immersive);
        return { element : group, map : map, immersive : immersive };
    }

};

export default RouteImmersiveDOM;
