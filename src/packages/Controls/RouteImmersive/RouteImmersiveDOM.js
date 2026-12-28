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
        // et pendant le téléchargement d'une photo
        this._photoLoading = element("div", "gpf-route-immersive__loading");
        this._photoLoading.setAttribute("role", "status");
        this._photoLoading.hidden = true;
        const photoSpinner = element("span", "gpf-route-immersive__spinner");
        photoSpinner.setAttribute("aria-hidden", "true");
        const photoWait = document.createElement("span");
        photoWait.textContent = "Chargement de la photo…";
        this._photoLoading.append(photoSpinner, photoWait);
        stage.tabIndex = -1;
        stage.append(this._canvas, this._viewerContainer, this._cornerDock, this._lookLoading, this._photoLoading);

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
        this._lookButton.setAttribute("aria-pressed", "false");
        this._exportButton = button(this._addUID("GProuteImmersiveExport"), "Exporter la vidéo", "fr-btn--tertiary", "Vidéo");
        withIcon(this._exportButton, "export");
        this._gpxButton = button(this._addUID("GProuteImmersiveGpx"), "Télécharger l'itinéraire (GPX)", "fr-btn--tertiary", "GPX");
        withIcon(this._gpxButton, "download");
        this._shareButton = button(this._addUID("GProuteImmersiveShare"), "Partager : copier le lien vers cet endroit", "fr-btn--tertiary", "Partager");
        withIcon(this._shareButton, "share");

        const transport = element("div", "gpf-route-immersive__group");
        transport.append(this._previousButton, this._playButton, this._nextButton);
        const actions = element("div", "gpf-route-immersive__group gpf-route-immersive__actions");
        actions.append(speedLabel, this._lookButton);
        // à gauche, ce qui sort de la page : vidéo, GPX et lien ; à droite, les réglages de la vue
        const tools = element("div", "gpf-route-immersive__group gpf-route-immersive__tools");
        tools.append(this._exportButton, this._gpxButton, this._shareButton);
        // barre de défilement et ses repères de changement de direction
        const timeline = element("div", "gpf-route-immersive__timeline");
        this._turnMarks = element("div", "gpf-route-immersive__turns");
        this._gapStrip = element("div", "gpf-route-immersive__gaps");
        this._gapStrip.hidden = true;
        this._gapStrip.setAttribute("role", "img");
        // profil altimétrique, à l'aplomb de la barre
        this._profile = element("div", "gpf-route-immersive__profile");
        this._profile.hidden = true;
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 1000 40");
        svg.setAttribute("preserveAspectRatio", "none");
        svg.setAttribute("aria-hidden", "true");
        this._profileArea = document.createElementNS(ns, "path");
        this._profileCursor = document.createElementNS(ns, "line");
        this._profileCursor.setAttribute("y1", "0");
        this._profileCursor.setAttribute("y2", "40");
        this._profileCursor.setAttribute("vector-effect", "non-scaling-stroke");
        svg.append(this._profileArea, this._profileCursor);
        const chart = element("div", "gpf-route-immersive__profile-chart");
        this._profileHigh = element("span", "gpf-route-immersive__profile-scale");
        this._profileLow = element("span", "gpf-route-immersive__profile-scale gpf-route-immersive__profile-scale--low");
        chart.append(svg, this._profileHigh, this._profileLow);
        // le titre replie et déplie le graphique
        this._profileToggle = element("button", "gpf-route-immersive__profile-toggle gpf-btn fr-btn fr-btn--sm fr-btn--tertiary-no-outline");
        this._profileToggle.type = "button";
        this._profileToggle.id = this._addUID("GProuteImmersiveProfileToggle");
        const profileTitle = document.createElement("span");
        profileTitle.textContent = "Profil";
        this._profileText = element("span", "gpf-route-immersive__profile-text");
        const profileIcon = element("span", "gpf-route-immersive__icon gpf-route-immersive__icon--profile");
        profileIcon.setAttribute("aria-hidden", "true");
        this._profileToggle.setAttribute("aria-label", "Profil altimétrique");
        this._profileToggle.append(profileIcon, profileTitle);
        this._profileToggle.title = "Afficher ou masquer le profil altimétrique";
        chart.id = this._addUID("GProuteImmersiveProfile");
        this._profileChart = chart;
        this._profileToggle.setAttribute("aria-controls", chart.id);
        chart.append(this._profileText);
        this._profile.append(chart);
        actions.append(this._profileToggle);
        timeline.append(this._turnMarks, this._progress, this._gapStrip, this._profile);
        toolbar.append(timeline, tools, transport, actions);
        overlay.append(header, stage, toolbar);
        // une seule bascule : dans le panneau sous « Arrivée », au-dessus de la mini-carte en immersion
        const views = this._createViewSwitch("GProuteImmersiveViews");
        this._closeButton = views.map;
        this._openButton = views.immersive;
        this._switch = views.element;

        // sous la bascule : couverture photo du trajet et partage
        this._summary = element("div", "gpf-route-immersive__summary");
        this._summaryText = element("p", "gpf-route-immersive__summary-text");
        this._summaryText.setAttribute("role", "status");
        this._contribute = element("a", "gpf-route-immersive__contribute fr-link fr-link--sm");
        this._contribute.href = "https://panoramax.fr";
        this._contribute.target = "_blank";
        this._contribute.rel = "noopener";
        this._contribute.textContent = "Ajouter les photos manquantes sur Panoramax";
        this._contribute.title = "Ajouter les photos manquantes sur Panoramax (nouvelle fenêtre)";
        this._shareStart = button(this._addUID("GProuteImmersiveShareStart"), "Partager : copier le lien vers cet itinéraire", "fr-btn--tertiary", "Partager");
        withIcon(this._shareStart, "share");
        this._gpxStart = button(this._addUID("GProuteImmersiveGpxStart"), "Télécharger l'itinéraire (GPX)", "fr-btn--tertiary", "GPX");
        withIcon(this._gpxStart, "download");
        const summaryActions = element("div", "gpf-route-immersive__summary-actions");
        summaryActions.append(this._shareStart, this._gpxStart);
        this._summary.append(this._summaryText, this._contribute, summaryActions);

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

        // messages d'état annoncés aux lecteurs d'écran, sans le détail photo par photo
        this._status = element("p", "gpf-route-immersive__status");
        this._status.setAttribute("role", "status");
        container.append(this._message, this._status, overlay, this._exportBar);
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
