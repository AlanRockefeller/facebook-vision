// Everything the extension knows about iNaturalist. The page tells us only which
// observation is open (the modal's permalink, or the URL of an observation page);
// photos, place, date and text come from the public API (api.inaturalist.org),
// fetched by the background page without cookies, so only public data is used.
// Loaded by the background page and by the iNaturalist content script.
(function (root) {
  "use strict";

  const OBS_PATH = /^\/observations\/(\d+)\/?$/;
  const MAX_IDS = 12;
  const MAX_COMMENTS = 10;
  const MAX_FIELDS = 15;
  const FIELD_CHARS = 200;

  // ------------------------------------------------------------ page (content script)

  function idFromHref(href) {
    try {
      const m = OBS_PATH.exec(new URL(href, "https://www.inaturalist.org/").pathname);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  // The observation the user is looking at: { id, modal, anchor } or null.
  // In Identify that's the open ObservationModal (React reuses it for next/prev, so
  // always re-read the id). On an observation's own page it's the URL.
  function currentObservation(doc, loc) {
    for (const modal of doc.querySelectorAll(".ObservationModal")) {
      const link = modal.querySelector("a.permalink[href]") || modal.querySelector('.obs-modal-header a[href*="/observations/"]');
      const id = link && idFromHref(link.getAttribute("href"));
      if (id) return { id, modal, anchor: modal.querySelector(".obs-modal-header") };
    }
    const m = OBS_PATH.exec((loc && loc.pathname) || "");
    if (m) return { id: m[1], modal: null, anchor: null };
    return null;
  }

  // ------------------------------------------------------------ API (background)

  // square.jpg (75 px) -> large.jpg (1024) or original.jpg (≤2048).
  function photoUrl(url, size) {
    return String(url || "").replace(/\/(square|thumb|small|medium|large|original)\.(\w+)(\?.*)?$/, `/${size}.$2$3`);
  }

  function clip(s, n) {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length <= n ? s : s.slice(0, n - 1) + "…";
  }

  function taxonText(t) {
    if (!t || !t.name) return "";
    const rank = t.rank && t.rank !== "species" ? `${t.rank} ` : "";
    const common = t.preferred_common_name ? ` (${t.preferred_common_name})` : "";
    return `${rank}${t.name}${common}`;
  }

  function coords(obs) {
    const g = obs.geojson && obs.geojson.coordinates;
    if (Array.isArray(g) && Number.isFinite(g[0]) && Number.isFinite(g[1])) return { lat: g[1], lng: g[0] };
    const m = /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*$/.exec(obs.location || "");
    if (m && Number.isFinite(Number(m[1])) && Number.isFinite(Number(m[2]))) return { lat: Number(m[1]), lng: Number(m[2]) };
    return null;
  }

  function placeOf(obs) {
    const c = coords(obs);
    if (!c) return null;
    const obscured = !!(obs.obscured || obs.geoprivacy === "obscured" || obs.taxon_geoprivacy === "obscured");
    const acc = Number(obs.public_positional_accuracy || obs.positional_accuracy) || 0;
    const name = clip(obs.place_guess, 120) || `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}`;
    let note = "";
    if (obscured) note = "obscured, about 20 km";
    else if (acc >= 1000) note = `±${Math.round(acc / 1000)} km`;
    return { label: name + (note ? ` (${note})` : ""), lat: c.lat, lng: c.lng, source: "inat", obscured };
  }

  // Hosts the extension may download from (see the manifest). Anything else, such
  // as the placeholder for a photo removed for copyright, is skipped.
  const PHOTO_HOSTS = /^https:\/\/(inaturalist-open-data\.s3\.amazonaws\.com|static\.inaturalist\.org)\/photos\//;

  // The API's observation -> the shape core.js keeps per post.
  function observationInfo(obs) {
    const photos = (obs.photos || []).filter((p) => p && PHOTO_HOSTS.test(p.url || "") && !p.hidden);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(obs.observed_on || "") ? obs.observed_on : null;
    const ids = (obs.identifications || [])
      .filter((i) => i && i.current !== false && i.taxon)
      .slice(-MAX_IDS)
      .map((i) => {
        const who = (i.user && i.user.login) || "someone";
        const own = i.own_observation ? " (observer)" : "";
        const body = i.body ? `: ${clip(i.body, 300)}` : "";
        return `${who}${own}: ${taxonText(i.taxon)}${body}`;
      });
    const comments = (obs.comments || [])
      .filter((c) => c && c.body && !c.hidden)
      .slice(0, MAX_COMMENTS)
      .map((c) => `${(c.user && c.user.login) || "someone"}: ${clip(c.body, 300)}`);
    const fields = (obs.ofvs || [])
      .filter((f) => f && f.name && f.value != null && f.value !== "")
      .slice(0, MAX_FIELDS)
      .map((f) => `${clip(f.name, 80)}: ${clip(f.value, FIELD_CHARS)}`);
    const login = (obs.user && obs.user.login) || "";
    const place = placeOf(obs);
    return {
      postId: `inat:${obs.id}`,
      site: "inat",
      obsId: String(obs.id),
      url: `https://www.inaturalist.org/observations/${obs.id}`,
      heading: [`Observation ${obs.id}`, login && `by ${login}`, taxonText(obs.taxon)].filter(Boolean).join(" · "),
      groupId: "",
      groupName: "",
      text: clip(obs.description, 4000),
      comments,
      photos: photos.map((p) => photoUrl(p.url, "original")), // Codex: up to 2048 px
      visionPhotos: photos.map((p) => photoUrl(p.url, "large")), // Vision uses 1024 px anyway
      thumbs: photos.map((p) => photoUrl(p.url, "square")),
      hiddenCount: 0,
      date,
      place,
      codexExtra: {
        source: "inaturalist",
        current_identifications: ids,
        observation_fields: fields,
        place_name: clip(obs.place_guess, 200),
        coordinates: place ? `${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}${place.obscured ? " (obscured)" : ""}` : "",
        quality_grade: obs.quality_grade || "",
      },
    };
  }

  const api = { idFromHref, currentObservation, photoUrl, observationInfo, placeOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FBVInat = api;
})(typeof window !== "undefined" ? window : globalThis);
