// Loads the real iNaturalist content scripts into jsdom with a fake `browser` and
// walks through Identify: open an observation, click Vision, go to the next one.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const Inat = require("../extension/lib/inat.js");

const EXT = path.join(__dirname, "../extension");
const SCRIPTS = ["lib/inat.js", "lib/vision-view.js", "content/ui.js", "content/core.js", "content/inat-main.js"];
const OBS = JSON.parse(fs.readFileSync(path.join(__dirname, "data/inat-observation.json"), "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(obs) {
  obs = obs || { current: OBS };
  const html = fs.readFileSync(path.join(__dirname, "data/inat-identify.html"), "utf8");
  const dom = new JSDOM(html, { url: "https://www.inaturalist.org/observations/identify", runScripts: "outside-only" });
  const w = dom.window;
  const sent = [];
  w.browser = {
    storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    runtime: {
      sendMessage: async (m) => {
        sent.push(m);
        if (m.type === "inatObservation" && m.id === "999") return { ok: false, error: "fake load failure" };
        if (m.type === "inatObservation") return { ok: true, info: Inat.observationInfo(Object.assign({}, obs.current, { id: Number(m.id) })) };
        if (m.type === "vision") return { ok: false, error: "fake vision" };
        return undefined;
      },
      connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
    },
  };
  w.console.info = () => {};
  for (const f of SCRIPTS) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));
  return { w, doc: w.document, sent };
}

function goTo(doc, id) {
  for (const a of doc.querySelectorAll('.ObservationModal a[href^="/observations/"]')) a.setAttribute("href", `/observations/${id}`);
}

test("Identify: button in the modal header, card inside the modal, follows next/prev", async () => {
  const { w, doc, sent } = setup();
  try {
    await sleep(2000);
    const header = doc.querySelector(".obs-modal-header");
    let bars = doc.querySelectorAll("fbv-bar");
    assert.equal(bars.length, 1);
    assert.equal(bars[0].parentElement, header);
    assert.equal(header.lastElementChild, bars[0], "appended last, after React's nodes");

    // Click Vision: card mounts inside the modal (focus trap) and Vision gets the observation.
    bars[0].shadowRoot.querySelector("button").click();
    await sleep(50);
    const card = doc.querySelector("fbv-card");
    assert.ok(card && doc.querySelector(".ObservationModal").contains(card));
    const v = sent.find((m) => m.type === "vision");
    assert.equal(v.postId, "inat:1234567");
    assert.deepEqual([v.place.lat, v.place.lng], [37.0412, -122.0631]);
    assert.equal(v.date, "2026-11-28");
    assert.match(v.photos[0], /photos\/11\/large\.jpg$/);
    assert.ok(card.shadowRoot.querySelector(".card.inmodal"));
    assert.match(card.shadowRoot.textContent, /Observation 1234567/);

    // Next observation: React reuses the modal and changes the link. The old card
    // goes at once, while the new observation is still loading...
    goTo(doc, "7654321");
    await sleep(400);
    assert.equal(doc.querySelector("fbv-card"), null, "previous observation's card hidden while loading");
    // ...and comes back on the new one once it has loaded.
    await sleep(1600);
    bars = doc.querySelectorAll("fbv-bar");
    assert.equal(bars.length, 1, "old button removed");
    assert.match(card.shadowRoot.textContent, /Observation 7654321/, "card followed");
    assert.match(card.shadowRoot.textContent, /Not run yet/);

    // Back to the first: its earlier result is still there, and going back doesn't
    // fetch it again (only a Vision or Codex run re-reads it).
    const fetches = () => sent.filter((m) => m.type === "inatObservation" && m.id === "1234567").length;
    const before = fetches();
    goTo(doc, "1234567");
    await sleep(2000);
    assert.match(card.shadowRoot.textContent, /fake vision/);
    assert.equal(fetches(), before);

    // Typing in the card must not reach iNat's keyboard shortcuts on document.
    let leaked = 0;
    doc.addEventListener("keydown", () => leaked++);
    card.shadowRoot.querySelector("input").dispatchEvent(new w.KeyboardEvent("keydown", { key: "a", bubbles: true, composed: true }));
    assert.equal(leaked, 0);

    // An observation that fails to load: no button, and the previous card stays hidden.
    goTo(doc, "999");
    await sleep(2000);
    assert.equal(doc.querySelector("fbv-card"), null, "no stale card beside a failed observation");
    assert.equal(doc.querySelectorAll("fbv-bar").length, 0);

    // Modal closed: button gone.
    doc.querySelector(".ObservationModal").remove();
    await sleep(400);
    assert.equal(doc.querySelectorAll("fbv-bar").length, 0);
  } finally {
    w.close();
  }
});

test("each run re-reads the observation, so changes made since it was opened are sent", async () => {
  const obs = { current: OBS };
  const { w, doc, sent } = setup(obs);
  try {
    await sleep(2000);
    const vision = () => doc.querySelector("fbv-bar").shadowRoot.querySelector("button");
    vision().click();
    await sleep(50);
    const first = sent.filter((m) => m.type === "vision")[0];
    assert.match(first.photos[0], /photos\/11\//);

    // Someone adds a photo first in line while the observation is open.
    obs.current = Object.assign({}, OBS, { photos: [{ id: 99, url: "https://inaturalist-open-data.s3.amazonaws.com/photos/99/square.jpg" }].concat(OBS.photos) });
    vision().click(); // Vision failed (fake), so clicking runs it again
    await sleep(50);
    const second = sent.filter((m) => m.type === "vision")[1];
    assert.ok(second, "second run");
    assert.match(second.photos[0], /photos\/99\//, "the new photo is sent");
    assert.deepEqual([second.place.lat, second.place.lng], [37.0412, -122.0631], "place kept");
  } finally {
    w.close();
  }
});
