// Background page: everything that needs host permissions or native messaging.
// Facebook's page can't call Vision (no CORS) or start programs, so the content
// script asks us.
"use strict";

const VISION = "https://vision.mycomap.org/api/v1";
// A Vision running on this computer: the same API v1, without an allowance.
const LOCAL = "http://127.0.0.1:8020/api";
const LOCAL_WAIT = 30e3; // ms; it normally answers in under a second
const HOST_NAME = "fbvision_codex";
const VISION_LONG = 1024;
const VISION_MAX_WAIT = 300; // seconds; a longer wait is shown as an error
const CODEX_LONG = 1600;

const DEFAULTS = {
  visionKey: "",
  visionLocalKey: "",
  codexModel: "",
  codexEffort: "",
  codexMaxPhotos: 6,
  savedPlaces: [],
  groupPlaces: {},
};

async function settings() {
  return Object.assign({}, DEFAULTS, await browser.storage.local.get(Object.keys(DEFAULTS)));
}

// ------------------------------------------------------------------ images

// url -> Promise<Blob> of the original; small LRU so re-runs don't refetch.
const originals = new Map();
const ORIGINALS_MAX = 60;

function original(url) {
  if (originals.has(url)) {
    const p = originals.get(url);
    originals.delete(url);
    originals.set(url, p);
    return p;
  }
  const p = fetch(url, { credentials: "omit" }).then((r) => {
    if (!r.ok) throw new Error(`Couldn't download a photo (HTTP ${r.status}).`);
    return r.blob();
  });
  p.catch(() => originals.delete(url));
  originals.set(url, p);
  while (originals.size > ORIGINALS_MAX) originals.delete(originals.keys().next().value);
  return p;
}

// Re-encode through a canvas: scales down and drops EXIF. OffscreenCanvas, because
// Chromium runs this file in a service worker, which has no document.
async function resized(url, maxLong, quality = 0.85) {
  const bmp = await createImageBitmap(await original(url));
  const k = Math.min(1, maxLong / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const b = await c.convertToBlob({ type: "image/jpeg", quality });
  if (!b) throw new Error("Couldn't re-encode a photo.");
  return b;
}

// ------------------------------------------------------------------ Chromium worker lifetime

// Chromium stops an idle service worker after 30 s, even mid-fetch. Any extension
// API call resets that timer, so ping one while work is in flight. Firefox's
// background page has a document and never needs it.
const IS_WORKER = typeof document === "undefined";
let inFlight = 0;
let keepAliveTimer = null;

function keepAlive(promise) {
  if (!IS_WORKER) return promise;
  if (inFlight++ === 0) keepAliveTimer = setInterval(() => browser.runtime.getPlatformInfo().catch(() => {}), 20e3);
  const done = () => {
    if (--inFlight === 0) clearInterval(keepAliveTimer);
  };
  promise.then(done, done);
  return promise;
}

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ------------------------------------------------------------------ Vision

function clientRef(postId) {
  // Facebook ids are bare; other sites' ids carry their prefix ("inat:123").
  const ref = /^[a-z]+:/.test(postId || "") ? postId : "fb:" + (postId || "unknown");
  return ref.length <= 64 ? ref : ref.slice(0, 64);
}

async function visionFetch(path, init, key) {
  const headers = Object.assign({ Authorization: `Bearer ${key}` }, (init && init.headers) || {});
  return fetch(VISION + path, Object.assign({}, init, { headers, credentials: "omit" }));
}

async function readError(r) {
  let body = null;
  try {
    body = await r.json();
  } catch {
    /* not JSON */
  }
  return { status: r.status, body, retryAfter: r.headers.get("Retry-After"), message: FBVVision.errorMessage(r.status, body, r.headers.get("Retry-After")) };
}

// Why the Vision on this computer can't be asked now, or "" when it's ready. Asked
// before each request: a refused connection fails at once, and while its models load
// (about 30 s) a request would hang. When it isn't running, the helper starts it if it's
// set up to, and the site answers meanwhile.
async function localOff(start = true) {
  try {
    const r = await fetch(LOCAL + "/health", { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(2000) });
    const state = r.ok ? ((await r.json()).preload || {}).state : "";
    if (state === "ready") return "";
    return state === "loading" ? "it's still loading" : "it isn't ready";
  } catch (e) {
    if (e && e.name === "TimeoutError") return "it didn't answer in time";
    if (!start) return "it isn't running";
    const r = await askHelper({ type: "vision_start" });
    return (r.ok && r.data.why) || "it isn't running";
  }
}

// { data }, or { why } it has to be vision.mycomap.org.
async function identifyLocal(form, key) {
  try {
    const r = await fetch(LOCAL + "/v1/identify", {
      method: "POST", body: form, credentials: "omit", headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(LOCAL_WAIT),
    });
    if (r.ok) return { data: await r.json() };
    if (r.status === 401) return { why: "it rejected its key; check it in the settings" };
    const body = await r.json().catch(() => null);
    // The server's own check of an iNaturalist observation for DNA data.
    if (body && body.code === "not_local") return { refused: true, why: String(body.detail || "it doesn't take this one").replace(/: ask vision\.mycomap\.org instead$/, "") };
    return { why: `it couldn't do this one (HTTP ${r.status})` };
  } catch (e) {
    return { why: e && e.name === "TimeoutError" ? "it didn't answer in time" : "it stopped answering" };
  }
}

// Asks the Vision on this computer when its key is set, and vision.mycomap.org when
// that isn't running, fails or may not take this find. notLocal: a reason already known.
// localOnly: don't go on to the site (it's in a wait, or nobody pressed). unasked:
// nobody pressed, so don't start the one here either. The reply's notLocal says why it
// wasn't answered here; it's absent when no local Vision is set up.
async function identifyVision({ postId, photos, place, date, notLocal, localOnly, unasked }) {
  const s = await settings();
  const urls = (photos || []).slice(0, 10);
  if (!urls.length) return { ok: false, error: "This post has no photos to send." };
  let why;
  if (s.visionLocalKey) why = notLocal || (await localOff(!unasked));
  const tryLocal = why === "";
  if (!tryLocal) {
    if (localOnly) return { ok: false, notLocal: why };
    if (!s.visionKey) return noSiteKey(why);
  }
  const blobs = await Promise.all(urls.map((u) => resized(u, VISION_LONG)));

  const form = new FormData();
  blobs.forEach((b, i) => form.append("photos", b, `photo${i + 1}.jpg`));
  form.append("top_k", "5");
  form.append("client_ref", clientRef(postId));
  if (place && Number.isFinite(place.lat) && Number.isFinite(place.lng)) {
    form.append("latitude", place.lat.toFixed(4));
    form.append("longitude", place.lng.toFixed(4));
  }
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) form.append("observed_on", date);
  if (tryLocal) {
    const local = await identifyLocal(form, s.visionLocalKey);
    if (local.data) return { ok: true, data: local.data, local: true };
    why = local.why;
    if (localOnly) return { ok: false, notLocal: why, refused: local.refused };
    if (!s.visionKey) return noSiteKey(why);
  }
  const r = await visionFetch("/identify", { method: "POST", body: form }, s.visionKey);
  if (r.ok) return { ok: true, data: await r.json(), notLocal: why };
  const err = await readError(r);
  const code = err.body && err.body.code;
  // retryIn: a short wait (busy, or the per-minute limit) that the page sits out
  // and then asks again. A used-up monthly allowance isn't one.
  const wait = Number((err.body && err.body.retry_after_seconds) || err.retryAfter) || 0;
  const passes = (r.status === 429 || r.status === 503) && code !== "quota_exceeded" && wait > 0 && wait <= VISION_MAX_WAIT;
  return { ok: false, error: err.message, status: r.status, needsKey: r.status === 401 || code === "key_inactive", retryIn: passes ? wait : undefined, limited: code === "rate_limited", notLocal: why };
}

function noSiteKey(why) {
  const add = "Add your MycoMap Vision key in the extension's settings.";
  return { ok: false, needsKey: true, error: why ? `The Vision on this computer can't answer this one: ${why}. ${add}` : add };
}

async function visionUsage(key) {
  const r = await visionFetch("/usage", {}, key);
  if (!r.ok) return { ok: false, error: (await readError(r)).message };
  return { ok: true, data: await r.json() };
}

// Is the Vision on this computer set up, running, and taking its key? Starts nothing.
async function localUp() {
  const { visionLocalKey } = await settings();
  return { up: !!visionLocalKey && (await localUsage(visionLocalKey, false)).ok };
}

async function localUsage(key, start = true) {
  const off = await localOff(start);
  if (off) return { ok: false, error: `The Vision on this computer can't be used now: ${off}.` };
  const r = await fetch(LOCAL + "/v1/usage", { credentials: "omit", headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
  return r.ok ? { ok: true } : { ok: false, error: r.status === 401 ? "It rejected this key." : `It refused the request (HTTP ${r.status}).` };
}

// ------------------------------------------------------------------ geocoding

const US_STATES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida",
  GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana",
  IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine",
  MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi",
  MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota",
  OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island",
  SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin",
  WY: "Wyoming",
};

async function geocode(q) {
  // Two letters are probably a US state. Asked for as a state, since a plain search
  // for "New York" or "Washington" can put the city first.
  const abbr = String(q).trim().toUpperCase();
  const state = Object.hasOwn(US_STATES, abbr) ? US_STATES[abbr] : null;
  const url = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&" +
    (state ? "country=United%20States&state=" + encodeURIComponent(state) : "q=" + encodeURIComponent(q));
  // The page stops waiting after 8 s; end the request then too, so stalled ones don't pile up.
  const r = await fetch(url, { credentials: "omit", headers: { "Accept-Language": "en" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) return { ok: false, error: `OpenStreetMap lookup failed (HTTP ${r.status}).` };
  const rows = await r.json();
  return {
    ok: true,
    results: rows.map((x) => ({ label: x.display_name, lat: Number(x.lat), lng: Number(x.lon) }))
      .filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng)),
  };
}

// ------------------------------------------------------------------ iNaturalist

// obs id -> { at, info }. Identify moves through many observations; going back
// to one shouldn't hit the API again for a while.
const inatCache = new Map();
const INAT_TTL = 10 * 60e3;

async function inatObservation(id, fresh) {
  if (!/^\d+$/.test(String(id))) return { ok: false, error: "Bad observation id." };
  const hit = inatCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < INAT_TTL) return { ok: true, info: hit.info };
  // No cookies: only what the public sees (obscured places stay obscured).
  const startedAt = Date.now();
  const r = await fetch(`https://api.inaturalist.org/v1/observations/${id}`, { credentials: "omit", cache: fresh ? "no-store" : "default", headers: { Accept: "application/json" } });
  if (!r.ok) return { ok: false, error: `iNaturalist API: HTTP ${r.status}` };
  const obs = ((await r.json()).results || [])[0];
  if (!obs) return { ok: false, error: "iNaturalist has no such observation (or it's private)." };
  const info = FBVInat.observationInfo(obs);
  // A fresh read can finish before an older ordinary one: keep the newer copy.
  const had = inatCache.get(id);
  if (!had || had.at <= startedAt) inatCache.set(id, { at: startedAt, info });
  while (inatCache.size > 200) inatCache.delete(inatCache.keys().next().value);
  return { ok: true, info };
}

const TAXON_WAIT = 4000; // ms, for a page you're waiting to see
const FIT_WAIT = 15000;

async function taxaApi(path, wait) {
  const r = await fetch(`https://api.inaturalist.org/v1/taxa${path}`, { credentials: "omit", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(wait) });
  if (!r.ok) throw new Error(r.status === 429 ? "iNaturalist is getting too many requests. Try again in a minute." : `iNaturalist API: HTTP ${r.status}`);
  return (await r.json()).results || [];
}

const findTaxon = async (name, rank, wait) =>
  FBVInat.taxonMatch(await taxaApi(`?per_page=30&q=${encodeURIComponent(FBVInat.plainName(name))}`, wait), name, rank);

// Answers already had, so that each box you tick asks only about its own name.
const taxa = new Map(); // key -> Promise
function once(key, ask) {
  let p = taxa.get(key);
  if (!p) {
    p = ask();
    p.catch(() => taxa.delete(key));
    taxa.set(key, p);
    while (taxa.size > 500) taxa.delete(taxa.keys().next().value);
  }
  return p;
}

// The finest taxon that holds every one of the names: { name, rank, ids } each, ids
// (its ancestors' and its own) when it's known already. A name iNaturalist doesn't
// have counts as its genus; if it hasn't that either it's left out, and `missing`.
async function fitTaxon(names) {
  const find = (name, rank) => once(`${rank || ""}|${name}`, () => findTaxon(name, rank, FIT_WAIT));
  const missing = [], asGenus = [], lists = [];
  await Promise.all(names.map(async (n) => {
    if (n.ids) return lists.push(n.ids);
    let t = await find(n.name, n.rank);
    const genus = (/^([A-Z][a-z-]+) /.exec(n.name) || [])[1];
    if (!t && genus) {
      t = await find(genus, "genus");
      if (t && t.rank !== "genus") t = null; // a section with that name, say
      if (t) asGenus.push({ name: n.name, genus });
    }
    if (t) lists.push(t.ancestor_ids);
    else missing.push(n.name);
  }));
  const id = FBVInat.commonTaxon(lists);
  if (!id) return { ok: true, taxon: null, missing, asGenus };
  const t = await once(`id|${id}`, async () => {
    const [found] = await taxaApi(`/${Number(id)}`, FIT_WAIT);
    if (!found) throw new Error("iNaturalist didn't return that taxon.");
    return found;
  });
  return { ok: true, taxon: { id: t.id, name: t.name, rank: t.rank, level: t.rank_level, label: FBVInat.taxonLabel(t) }, missing, asGenus };
}

// iNaturalist's matches for what you've typed, common names included.
async function suggestTaxa(q) {
  const list = await taxaApi(`/autocomplete?per_page=8&q=${encodeURIComponent(FBVInat.plainName(q))}`, FIT_WAIT);
  return { ok: true, results: list.filter((t) => t.is_active !== false && t.ancestor_ids)
    .map((t) => ({ name: t.name, rank: t.rank, common: t.preferred_common_name || "", ids: t.ancestor_ids })) };
}

// Open a name's iNaturalist page in a new tab, or its search when it has none.
async function openTaxon(name, behind, from) {
  const q = FBVInat.plainName(name);
  let url = "https://www.inaturalist.org/taxa/search?q=" + encodeURIComponent(q);
  try {
    const taxon = await findTaxon(name, null, TAXON_WAIT);
    if (taxon) url = `https://www.inaturalist.org/taxa/${Number(taxon.id)}`;
  } catch {
    /* no answer: the search */
  }
  // Beside the tab it was clicked in, as a link would be.
  await browser.tabs.create(Object.assign({ url, active: !behind }, from && { openerTabId: from.id, windowId: from.windowId, index: from.index + 1 }));
  return { ok: true };
}

// ------------------------------------------------------------------ Codex (native helper)

function helperError(e) {
  const msg = (e && e.message) || String(e || "");
  if (/no such native application|not found|manifest/i.test(msg)) {
    return "The Codex helper isn't installed. Run host/install-host.sh, then reload the page.";
  }
  return msg || "The Codex helper stopped unexpectedly.";
}

browser.runtime.onConnect.addListener((tab) => {
  if (tab.name !== "codex") return;
  let native = null;
  let finished = false;
  const send = (m) => {
    try {
      tab.postMessage(m);
    } catch {
      /* tab gone */
    }
  };

  tab.onMessage.addListener((msg) => keepAlive(onTabMessage(msg)));

  async function onTabMessage(msg) {
    if (msg.type === "cancel") {
      finished = true;
      if (native) {
        try {
          native.postMessage({ type: "cancel" });
        } catch {
          /* already gone */
        }
        native.disconnect();
      }
      return;
    }
    if (msg.type !== "start" || native) return;
    try {
      const s = await settings();
      const urls = (msg.photos || []).slice(0, Math.max(1, Math.min(8, Number(s.codexMaxPhotos) || 6)));
      send({ type: "status", phase: "Preparing photos…" });
      const photos = await Promise.all(urls.map(async (u) => toBase64(await resized(u, CODEX_LONG))));
      if (finished) return;
      native = browser.runtime.connectNative(HOST_NAME);
      native.onMessage.addListener((m) => {
        if (m.type === "result" || m.type === "error") finished = true;
        send(m);
      });
      native.onDisconnect.addListener((p) => {
        if (!finished) {
          finished = true;
          // Firefox sets port.error; Chromium sets runtime.lastError instead.
          send({ type: "error", message: helperError(p.error || browser.runtime.lastError) });
        }
      });
      native.postMessage({
        type: "identify",
        photos,
        context: msg.context || {},
        model: s.codexModel || undefined,
        effort: s.codexEffort || undefined,
      });
      send({ type: "status", phase: "Codex is looking…", elapsed: 0 });
    } catch (e) {
      finished = true;
      send({ type: "error", message: helperError(e) });
    }
  }

  tab.onDisconnect.addListener(() => {
    finished = true;
    if (native) native.disconnect(); // the helper sees EOF and kills Codex
  });
});

// ------------------------------------------------------------------ one-answer helper requests

// One question, one answer from the helper: { ok, data } or { ok: false, error, setup }.
async function askHelper(message) {
  let r;
  try {
    r = await browser.runtime.sendNativeMessage(HOST_NAME, message);
  } catch (e) {
    return { ok: false, error: helperError(e) };
  }
  if (r && r.data) return { ok: true, data: r.data };
  return { ok: false, error: (r && r.message) || "The helper didn't answer.", setup: !!(r && r.setup) };
}

// ------------------------------------------------------------------ messages

function handleMessage(msg, sender) {
  switch (msg && msg.type) {
    case "vision":
      return identifyVision(msg).catch((e) => ({ ok: false, error: e.message || String(e) }));
    case "inatObservation":
      return inatObservation(String(msg.id), !!msg.fresh).catch((e) => ({ ok: false, error: e.message || String(e) }));
    case "openTaxon":
      return openTaxon(String(msg.name || ""), !!msg.behind, sender && sender.tab);
    case "fitTaxon":
      return fitTaxon(msg.names || []).catch((e) => ({ ok: false, error: e.message || String(e) }));
    case "suggestTaxa":
      return suggestTaxa(String(msg.q || "")).catch((e) => ({ ok: false, error: e.message || String(e) }));
    case "geocode":
      return geocode(msg.q).catch((e) => ({ ok: false, error: e.message || String(e) }));
    case "usage":
      return visionUsage(msg.key).catch((e) => ({ ok: false, error: e.message || String(e) }));
    case "localUsage":
      return localUsage(msg.key).catch((e) => ({ ok: false, error: e.message || String(e) }));
    case "localUp":
      return localUp().catch(() => ({ up: false }));
    case "helperPing":
      return browser.runtime.sendNativeMessage(HOST_NAME, { type: "ping" })
        .then((r) => ({ ok: true, data: r }))
        .catch((e) => ({ ok: false, error: helperError(e) }));
    case "barcode":
      return askHelper({ type: "barcode", sequence: String(msg.sequence || ""), observation: String(msg.observation || "") });
    case "barcodeUpdate":
      return askHelper({ type: "barcode_update" });
    case "openOptions":
      return browser.runtime.openOptionsPage();
    default:
      return undefined;
  }
}

// Reply through sendResponse: Firefox also takes a returned promise, but Chromium
// doesn't everywhere, and sendResponse plus `return true` works in both.
browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const p = handleMessage(msg, sender);
  if (p === undefined) return false;
  keepAlive(Promise.resolve(p)).then(sendResponse, (e) => sendResponse({ ok: false, error: (e && e.message) || String(e) }));
  return true;
});

(browser.action || browser.browserAction).onClicked.addListener(() => browser.runtime.openOptionsPage());
