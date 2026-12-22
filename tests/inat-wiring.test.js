// Loads the real iNaturalist content scripts into jsdom with a fake `browser` and
// walks through Identify: open an observation, click Vision, go to the next one.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { captureCards, cardRoot } = require("./card-root");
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
        if (m.type === "geocode") return { ok: true, results: [{ label: m.q + ", California", lat: 39.3, lng: -123.8 }] };
        return undefined;
      },
      connect: () => {
        sent.push({ type: "codexConnect" });
        return { onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} };
      },
    },
  };
  w.console.info = () => {};
  captureCards(w);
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
    assert.ok(cardRoot(card).querySelector(".card.inmodal"));
    assert.match(cardRoot(card).textContent, /Observation 1234567/);

    // Next observation: React reuses the modal and changes the link. Nothing has
    // run on it, so the card goes away and only its button shows.
    goTo(doc, "7654321");
    await sleep(400);
    assert.equal(doc.querySelector("fbv-card"), null, "previous observation's card hidden at once");
    await sleep(1600);
    bars = doc.querySelectorAll("fbv-bar");
    assert.equal(bars.length, 1, "old button removed, new one in");
    assert.equal(doc.querySelector("fbv-card"), null, "no card on an observation nothing ran on");

    // Back to the first: the card comes back with its earlier result, and going
    // back doesn't fetch it again (only a Vision or Codex run re-reads it).
    const fetches = () => sent.filter((m) => m.type === "inatObservation" && m.id === "1234567").length;
    const before = fetches();
    goTo(doc, "1234567");
    await sleep(2000);
    assert.ok(doc.querySelector("fbv-card"), "card back on the observation Vision ran on");
    assert.match(cardRoot(card).textContent, /Observation 1234567/);
    assert.match(cardRoot(card).textContent, /fake vision/);
    assert.equal(fetches(), before);

    // Closed with ×: it stays closed there, through next and back...
    cardRoot(card).querySelector("button.x").click();
    goTo(doc, "7654321");
    await sleep(600);
    goTo(doc, "1234567");
    await sleep(600);
    assert.equal(doc.querySelector("fbv-card"), null, "closed card stays closed");
    // ...until its button is pressed again.
    doc.querySelector("fbv-bar").shadowRoot.querySelector("button").click();
    await sleep(50);
    assert.ok(doc.querySelector("fbv-card"), "button brings it back");

    // Typing in the card must not reach iNat's keyboard shortcuts on document.
    let leaked = 0;
    doc.addEventListener("keydown", () => leaked++);
    const root = cardRoot(doc.querySelector("fbv-card"));
    const place = root.querySelector('input[type="text"]');
    place.focus();
    for (const key of ["a", "v", "C"]) {
      const ev = new w.KeyboardEvent("keydown", { key, shiftKey: key === "C", bubbles: true, composed: true, cancelable: true });
      assert.ok(place.isConnected);
      assert.ok(place.dispatchEvent(ev), `typing ${key} must not activate a shortcut`);
    }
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

test("dark pages get the dark card and button", async () => {
  const { w, doc } = setup();
  try {
    await sleep(2000);
    const bar = doc.querySelector("fbv-bar");
    assert.equal(bar.classList.contains("fbv-dark"), false, "light page: light button");
    bar.shadowRoot.querySelector("button").click();
    await sleep(50);
    const card = doc.querySelector("fbv-card");
    assert.equal(card.classList.contains("fbv-dark"), false);

    // A dark-mode extension restyles the modal's content box.
    doc.querySelector(".ObservationModal").style.backgroundColor = "rgb(24, 26, 27)";
    await sleep(2500); // next scan
    assert.ok(bar.classList.contains("fbv-dark"), "button follows");
    assert.ok(card.classList.contains("fbv-dark"), "card follows");

    // Dark Reader's own marker counts too, and turning it off goes back to light.
    doc.querySelector(".ObservationModal").style.backgroundColor = "";
    doc.documentElement.setAttribute("data-darkreader-scheme", "dark");
    await sleep(2500);
    assert.ok(card.classList.contains("fbv-dark"));
    doc.documentElement.removeAttribute("data-darkreader-scheme");
    await sleep(2500);
    assert.equal(card.classList.contains("fbv-dark"), false, "back to light");
  } finally {
    w.close();
  }
});

test("keys: v opens Vision, Shift+C opens Codex, Identify sees neither; c is left alone", async () => {
  const { w, doc, sent } = setup();
  const press = (key, opts) => {
    const target = (opts && opts.target) || doc.body;
    const events = ["keydown", "keypress", "keyup"].map((type) => {
      const e = new w.KeyboardEvent(type, Object.assign({ key, bubbles: true, cancelable: true, composed: true }, opts));
      target.dispatchEvent(e);
      return e;
    });
    return events[0];
  };
  const count = (type) => sent.filter((m) => m.type === type).length;
  let identifySaw = [];
  for (const type of ["keydown", "keypress", "keyup"]) doc.addEventListener(type, (e) => identifySaw.push(`${type}:${e.key}`));
  try {
    // Pressed before the observation has loaded: it loads at once and Vision runs.
    press("v");
    await sleep(500);
    assert.equal(count("vision"), 1, "v opened Vision");
    assert.ok(doc.querySelector("fbv-card"), "and the card");
    assert.deepEqual(identifySaw, [], "Identify never saw v");

    // Loaded now: v runs at once, with no wait.
    cardRoot(doc.querySelector("fbv-card")).querySelector("button.x").click();
    press("v");
    await sleep(20);
    assert.ok(doc.querySelector("fbv-card"), "v reopens the card at once");

    // Lower-case c is Identify's comment key: untouched, and no Codex.
    const c = press("c");
    assert.equal(c.defaultPrevented, false);
    assert.deepEqual(identifySaw, ["keydown:c", "keypress:c", "keyup:c"]);
    assert.equal(count("codexConnect"), 0);

    // Shift+C opens Codex, and Identify never sees it.
    identifySaw = [];
    press("C", { shiftKey: true });
    await sleep(100);
    assert.equal(count("codexConnect"), 1, "Shift+C opened Codex");
    assert.deepEqual(identifySaw, []);

    // Caps Lock's C (no Shift) is Identify's comment key, not Codex.
    identifySaw = [];
    press("C");
    await sleep(50);
    assert.equal(count("codexConnect"), 1);
    assert.deepEqual(identifySaw, ["keydown:C", "keypress:C", "keyup:C"]);

    // Typing in a text box (iNat's comment box, or the card's place box) is just typing.
    const box = doc.createElement("textarea");
    doc.body.append(box);
    const before = count("vision");
    press("v", { target: box });
    press("C", { shiftKey: true, target: box });
    await sleep(300);
    assert.equal(count("codexConnect"), 1);
    assert.ok(identifySaw.includes("keydown:v"), "typed v reaches the page");

    // Modal closed: the keys do nothing and pass through.
    doc.querySelector(".ObservationModal").remove();
    identifySaw = [];
    press("v");
    await sleep(300);
    assert.deepEqual(identifySaw, ["keydown:v", "keypress:v", "keyup:v"]);
    assert.equal(count("vision"), before);
  } finally {
    w.close();
  }
});

test("keys: v then Shift+C before the observation has loaded runs both", async () => {
  const { w, doc, sent } = setup();
  try {
    for (const [key, shiftKey] of [["v", false], ["C", true]]) {
      doc.body.dispatchEvent(new w.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
    }
    await sleep(500);
    assert.equal(sent.filter((m) => m.type === "vision").length, 1, "Vision ran");
    assert.equal(sent.filter((m) => m.type === "codexConnect").length, 1, "Codex ran");
  } finally {
    w.close();
  }
});

test("keys: a place highlighted in the modal goes with v and Shift+C, even before the observation loads", async () => {
  const { w, doc, sent } = setup();
  w.FBVUi.trusted = () => true; // jsdom's events are never trusted; a real key press is
  const modal = doc.querySelector(".ObservationModal");
  const p = doc.createElement("p");
  p.textContent = "Seen near Mendocino today";
  modal.append(p);
  const outside = doc.createElement("p");
  outside.textContent = "Marin County";
  doc.body.append(outside);
  const select = (el, part) => {
    const t = el.firstChild, at = t.data.indexOf(part);
    const r = doc.createRange();
    r.setStart(t, at);
    r.setEnd(t, at + part.length);
    w.getSelection().removeAllRanges();
    w.getSelection().addRange(r);
  };
  const press = (key, opts) => ["keydown", "keypress", "keyup"].forEach((type) =>
    doc.body.dispatchEvent(new w.KeyboardEvent(type, Object.assign({ key, bubbles: true, cancelable: true, composed: true }, opts))));
  try {
    select(outside, "Marin County");
    press("v");
    await sleep(500);
    assert.equal(sent.filter((m) => m.type === "geocode").length, 0, "a highlight outside the modal is ignored");

    w.getSelection().removeAllRanges();
    goTo(doc, 777); // another observation, not loaded yet
    await sleep(300);
    select(p, "Mendocino");
    press("v");
    press("C", { shiftKey: true });
    await sleep(500);
    const geocodes = sent.filter((m) => m.type === "geocode");
    assert.deepEqual(geocodes.map((m) => m.q), ["Mendocino"], "looked up once for both keys");
    const vision = sent.filter((m) => m.type === "vision").pop();
    assert.equal(vision.place.label, "Mendocino, California");
    assert.equal(sent.filter((m) => m.type === "codexConnect").length, 1, "Codex ran too");
  } finally {
    w.close();
  }
});

test("keys before loading: a new highlight retires the press made with another one", async () => {
  const { w, doc, sent } = setup();
  w.FBVUi.trusted = () => true;
  const modal = doc.querySelector(".ObservationModal");
  const p = doc.createElement("p");
  p.textContent = "Mendocino or maybe Fort Bragg";
  modal.append(p);
  const select = (part) => {
    const t = p.firstChild, at = t.data.indexOf(part);
    const r = doc.createRange();
    r.setStart(t, at);
    r.setEnd(t, at + part.length);
    w.getSelection().removeAllRanges();
    w.getSelection().addRange(r);
  };
  const press = (key, opts) => ["keydown", "keypress", "keyup"].forEach((type) =>
    doc.body.dispatchEvent(new w.KeyboardEvent(type, Object.assign({ key, bubbles: true, cancelable: true, composed: true }, opts))));
  try {
    select("Mendocino");
    press("v");
    w.getSelection().removeAllRanges();
    press("v"); // a plain press doesn't drop the highlighted one
    select("Fort Bragg");
    press("C", { shiftKey: true });
    await sleep(500);
    assert.deepEqual(sent.filter((m) => m.type === "geocode").map((m) => m.q), ["Fort Bragg"]);
    const visions = sent.filter((m) => m.type === "vision");
    assert.ok(visions.length >= 1, "the plain v press still runs Vision");
    assert.ok(visions.every((m) => !m.place || !/Mendocino/.test(m.place.label)), "the Mendocino press was retired");
    assert.equal(sent.filter((m) => m.type === "codexConnect").length, 1);
  } finally {
    w.close();
  }
});

test("keys before loading: a plain press keeps the queued highlighted press for that tool", async () => {
  const { w, doc, sent } = setup();
  w.FBVUi.trusted = () => true;
  const p = doc.createElement("p");
  p.textContent = "Seen near Mendocino";
  doc.querySelector(".ObservationModal").append(p);
  const r = doc.createRange();
  r.setStart(p.firstChild, 10);
  r.setEnd(p.firstChild, 19);
  w.getSelection().addRange(r);
  const press = (key) => ["keydown", "keypress", "keyup"].forEach((type) =>
    doc.body.dispatchEvent(new w.KeyboardEvent(type, { key, bubbles: true, cancelable: true, composed: true })));
  try {
    press("v");
    w.getSelection().removeAllRanges();
    press("v");
    await sleep(500);
    assert.deepEqual(sent.filter((m) => m.type === "geocode").map((m) => m.q), ["Mendocino"]);
    assert.equal(sent.filter((m) => m.type === "vision").pop().place.label, "Mendocino, California");
  } finally {
    w.close();
  }
});
