// Runs in iNaturalist's own page world ("world": "MAIN"), where React's handlers
// can be reached; it has no extension APIs. Identify opens an observation by a click
// on its tile, and the tile goes with its page of results. Its click handler still
// works after that, so inat-main.js has it kept here before leaving an observation
// a run is going on. The two talk by events; preventDefault() means "done".
(function () {
  "use strict";

  const MAX = 300;
  const openers = new Map(); // obs id -> the tile's onClick

  // On the tile's link, detail: the observation's id.
  document.addEventListener("fbv-keep", (e) => {
    const key = Object.keys(e.target).find((k) => /^__react(EventHandlers|Props)\$/.test(k)); // React 16, 17+
    const open = key && e.target[key] && e.target[key].onClick;
    if (typeof open !== "function") return;
    openers.delete(e.detail);
    openers.set(e.detail, open);
    if (openers.size > MAX) openers.delete(openers.keys().next().value);
    e.preventDefault();
  });

  document.addEventListener("fbv-open", (e) => {
    const open = openers.get(e.detail);
    if (!open) return;
    open({ preventDefault() {}, stopPropagation() {} });
    e.preventDefault();
  });
})();
