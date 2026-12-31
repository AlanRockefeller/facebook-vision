// Identify with Vision on this computer: pressing it stays, and a card left open looks
// along. The page here acts like iNaturalist's: ‹ › and the arrows' keyup move
// through the grid and empty the comment draft; a tile click opens its observation
// and leaves the draft.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { captureCards, cardRoot } = require("./card-root");
const { JSDOM } = require("jsdom");
const Inat = require("../extension/lib/inat.js");

const EXT = path.join(__dirname, "../extension");
const SCRIPTS = ["content/inat-page.js", "lib/inat.js", "lib/vision-view.js", "content/ui.js", "content/core.js", "content/inat-main.js"];
const OBS = JSON.parse(fs.readFileSync(path.join(__dirname, "data/inat-observation.json"), "utf8"));
const ANSWER = JSON.parse(fs.readFileSync(path.join(__dirname, "data/vision-answer.json"), "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FIRST = ["1", "2", "3", "4"];

async function setup({ stored = {}, tiles = true, geocode, react = true, local = false, obs = {} } = {}) {
  const html = fs.readFileSync(path.join(__dirname, "data/inat-identify.html"), "utf8").replaceAll("1234567", "1");
  const w = new JSDOM(html, { url: "https://www.inaturalist.org/observations/identify", runScripts: "outside-only" }).window;
  const doc = w.document;
  const listeners = [];
  const vision = {}; // obs id -> resolve
  let IDS = FIRST;
  const page = { at: 0, draft: "", finished: false, tabs: 0, local };
  const sent = [];
  const show = () => { for (const a of doc.querySelectorAll('.ObservationModal a[href^="/observations/"]')) a.setAttribute("href", "/observations/" + (page.gone || IDS[page.at])); };
  const step = (d) => {
    page.draft = "";
    if (page.gone) { // not in the results: › opens the first, ‹ does nothing
      if (d < 0) return;
      page.gone = null;
      page.at = -1;
    }
    if (page.at + d >= IDS.length) page.finished = true;
    else if (page.at + d >= 0) page.at += d;
    show();
  };
  doc.querySelector(".nav-buttons").innerHTML = '<button class="nav-button">‹</button><button class="next nav-button">›</button><button class="close-button nav-button">×</button>';
  // As iNaturalist's: a page of results replaces the grid, and its tiles' React handlers outlive them.
  const results = (ids) => {
    IDS = ids;
    page.at = 0;
    page.gone = null;
    page.finished = false;
    doc.querySelector(".ObservationsGrid").innerHTML = IDS.map((id) => `<div class="ObservationsGridItem"><a class="media photo" target="_blank" href="/observations/${id}"></a><a href="/observations/${id}">name</a></div>`).join("");
    if (react) for (const a of doc.querySelectorAll("a.media")) {
      const id = a.getAttribute("href").split("/").pop();
      a.__reactEventHandlers$x1 = { onClick(e) { e.preventDefault(); page.at = IDS.indexOf(id); page.gone = page.at < 0 ? id : null; show(); } };
    }
    show();
  };
  if (tiles) results(FIRST);
  doc.addEventListener("click", (e) => {
    if (e.target.matches(".nav-button.next")) step(1);
    else if (e.target.matches(".nav-button:not(.close-button)")) step(-1);
    else if (e.target.matches("a.media")) {
      e.preventDefault();
      page.gone = null;
      page.at = IDS.indexOf(e.target.getAttribute("href").split("/").pop());
      show();
    }
  });
  doc.addEventListener("keyup", (e) => {
    if (e.target.matches("textarea")) return;
    if (e.key === "ArrowRight") step(1);
    if (e.key === "ArrowLeft") step(-1);
  });
  w.browser = {
    storage: { local: { get: async () => stored, set: async () => {} }, onChanged: { addListener: (f) => listeners.push(f) } },
    runtime: {
      sendMessage: async (m) => {
        if (m.type === "inatObservation") return { ok: true, info: Inat.observationInfo(Object.assign({}, OBS, { id: Number(m.id), ofvs: [] }, obs[m.id])) };
        if (m.type === "localUp") return page.slow ? new Promise((r) => page.slow.push(r)) : { up: page.local };
        if (m.type === "vision") {
          sent.push(m.postId.split(":")[1] + (m.localOnly && m.unasked ? " here" : ""));
          return new Promise((r) => (vision[m.postId.split(":")[1]] = r));
        }
        if (m.type === "geocode") return geocode();
        return undefined;
      },
      connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
    },
  };
  w.console.info = () => {};
  captureCards(w);
  for (const f of SCRIPTS) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));
  await sleep(20);
  const press = (key, opts = {}) => {
    for (const type of ["keydown", "keyup"]) (opts.target || doc.body).dispatchEvent(new w.KeyboardEvent(type, { key, shiftKey: !!opts.shiftKey, bubbles: true, cancelable: true }));
  };
  const at = () => page.gone || IDS[page.at];
  const right = () => { press("ArrowRight"); return at(); };
  const answer = async (id, r) => { vision[id](r || { ok: true, data: ANSWER }); await sleep(10); };
  const v = async () => { press("v"); await sleep(350); }; // loads, runs, skips
  const card = () => { const c = doc.querySelector("fbv-card"); return c && cardRoot(c).textContent; };
  const note = () => { const b = doc.querySelector("fbv-bar"); return b ? b.shadowRoot.querySelector(".barnote").textContent : null; };
  const setting = (on) => { for (const f of listeners) f({ skipAhead: { newValue: on } }, "local"); };
  return { w, doc, page, vision, sent, press, at, right, answer, v, card, note, setting, results };
}

const HERE = { ok: true, data: ANSWER, local: true };
const settled = () => sleep(1000); // a scan, the wait on each observation, and the look-up

test("Vision on this computer: v stays on the observation; Codex and finds for the site still skip", async () => {
  const { w, press, at, right, answer, v, card } = await setup({ local: true, stored: { lookAlong: false }, obs: { 3: { description: "Will be sequenced" } } });
  try {
    await sleep(300);
    await v();
    assert.equal(at(), "1");
    await answer("1", HERE);
    assert.match(card(), /Panaeolus[^]*Answered on this computer/);
    assert.equal(right(), "2", "seen, so it doesn't come back");
    await sleep(1700);
    assert.equal(card(), null, "looking along is off");
    press("C", { shiftKey: true });
    assert.equal(at(), "3");
    await sleep(1300);
    await v();
    assert.equal(at(), "4", "asked at the site, so it moves on");
  } finally {
    w.close();
  }
});

test("Vision on this computer: an answer you didn't wait for comes back with →", async () => {
  const { w, at, right, answer, v, sent } = await setup({ local: true });
  try {
    await sleep(300);
    await v();
    assert.equal(right(), "2");
    await answer("1", HERE);
    assert.equal(right(), "1");
    assert.equal(sent[0], "1");
  } finally {
    w.close();
  }
});

test("the card left open looks up each observation you come to, here only, until it's closed", async () => {
  const { w, doc, page, at, press, right, answer, v, card, sent } = await setup({ local: true, obs: { 3: { description: "Will be sequenced" } } });
  try {
    await settled();
    assert.deepEqual(sent, [], "nothing before the card is opened");
    await v();
    await answer("1", HERE);
    right();
    await settled();
    assert.deepEqual(sent, ["1", "2 here"]);
    assert.match(card(), /Observation 2\b/);
    await answer("2", HERE);
    assert.match(card(), /Panaeolus/);
    await sleep(100); // the next one is read meanwhile
    right();
    await sleep(300);
    assert.match(card(), /Observation 3\b/, "stays open");
    await settled();
    assert.equal(sent.length, 2, "one for the site isn't asked without a press");
    assert.match(card(), /Not looked up by itself: its text[^]*sequenced[^]*Run asks vision\.mycomap\.org/);
    cardRoot(doc.querySelector("fbv-card")).querySelector("button.x").click();
    right();
    await settled();
    assert.equal(at(), "4");
    assert.equal(card(), null);
    assert.equal(sent.length, 2, "closed: no more look-ups");
  } finally {
    w.close();
  }
});

test("looking along passes over observations that flash by, and stops when the server does", async () => {
  const { w, page, right, answer, v, card, sent } = await setup({ local: true });
  try {
    await sleep(300);
    await v();
    await answer("1", HERE);
    await sleep(100);
    right();
    right();
    await settled();
    assert.deepEqual(sent, ["1", "3 here"]);
    page.local = false;
    await answer("3", { ok: false, notLocal: "it isn't running" });
    assert.match(card(), /Not looked up by itself: it isn't running/);
    right();
    await settled();
    await settled();
    assert.equal(sent.length, 2);
    assert.match(card(), /Not run yet/);
  } finally {
    w.close();
  }
});

test("v during a look-up that this computer then refuses asks the site; refused ones aren't asked again", async () => {
  const { w, press, right, answer, v, card, sent } = await setup({ local: true });
  try {
    await sleep(300);
    await v();
    await answer("1", HERE);
    right();
    await settled();
    press("v");
    await answer("2", { ok: false, notLocal: "2 has DNA data", refused: true });
    await sleep(50);
    assert.deepEqual(sent, ["1", "2 here", "2"]);
    await answer("2", { ok: true, data: ANSWER, notLocal: "2 has DNA data" });
    assert.match(card(), /Not on this computer: 2 has DNA data/);
    right();
    await settled();
    await answer("3", { ok: false, notLocal: "3 has DNA data", refused: true });
    press("ArrowLeft");
    await settled();
    right();
    await settled();
    assert.equal(sent.filter((x) => x.startsWith("3")).length, 1);
    assert.match(card(), /Not looked up by itself: 3 has DNA data/);
  } finally {
    w.close();
  }
});

test("Codex alone doesn't open the card on the next observation", async () => {
  const { w, press, at, card, sent } = await setup({ local: true });
  try {
    await sleep(300);
    press("C", { shiftKey: true });
    await sleep(350);
    assert.equal(at(), "2");
    await sleep(1500);
    assert.equal(card(), null);
    assert.deepEqual(sent, []);
  } finally {
    w.close();
  }
});

test("v during a look-up, then moving on: its answer comes back with →", async () => {
  const { w, press, at, right, answer, v, sent } = await setup({ local: true });
  try {
    await sleep(300);
    await v();
    await answer("1", HERE);
    right();
    await settled();
    press("v");
    assert.equal(at(), "2", "stays");
    assert.equal(right(), "3");
    await answer("2", HERE);
    assert.deepEqual(sent.slice(0, 2), ["1", "2 here"], "not asked twice");
    assert.equal(right(), "2");
  } finally {
    w.close();
  }
});

test("whether it's running: a late reply about an earlier observation doesn't count, and it's asked again on a long stay", async () => {
  const { w, page, at, right, v } = await setup({ local: false });
  try {
    await sleep(300);
    page.slow = [];
    right();
    await sleep(300);
    right();
    await sleep(300);
    assert.equal(page.slow.length, 2);
    page.slow[1]({ up: true });
    await sleep(10);
    page.slow[0]({ up: false });
    page.slow = null;
    await v();
    assert.equal(at(), "3", "stays: it's running");
    page.local = true;
    w.document.querySelector('a.media[href="/observations/2"]').click();
    await sleep(1500);
    page.local = false; // stops while you stay here
    const real = w.Date.now;
    w.Date.now = () => real() + 11000;
    Object.defineProperty(w.document, "hidden", { value: false }); // jsdom's is true
    await sleep(2600);
    await v();
    assert.equal(at(), "3", "skips again");
  } finally {
    w.close();
  }
});
