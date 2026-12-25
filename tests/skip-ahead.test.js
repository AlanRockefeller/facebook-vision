// Skipping ahead in Identify: a run moves on, and its answer comes back with the
// next →. The page here acts like iNaturalist's: ‹ › and the arrows' keyup move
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
const SCRIPTS = ["lib/inat.js", "lib/vision-view.js", "content/ui.js", "content/core.js", "content/inat-main.js"];
const OBS = JSON.parse(fs.readFileSync(path.join(__dirname, "data/inat-observation.json"), "utf8"));
const ANSWER = JSON.parse(fs.readFileSync(path.join(__dirname, "data/vision-answer.json"), "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const IDS = ["1", "2", "3", "4"];

async function setup({ stored = {}, tiles = true, geocode } = {}) {
  const html = fs.readFileSync(path.join(__dirname, "data/inat-identify.html"), "utf8").replaceAll("1234567", "1");
  const w = new JSDOM(html, { url: "https://www.inaturalist.org/observations/identify", runScripts: "outside-only" }).window;
  const doc = w.document;
  const listeners = [];
  const vision = {}; // obs id -> resolve
  const page = { at: 0, draft: "", finished: false, tabs: 0 };
  const show = () => { for (const a of doc.querySelectorAll('.ObservationModal a[href^="/observations/"]')) a.setAttribute("href", "/observations/" + IDS[page.at]); };
  const step = (d) => {
    page.draft = "";
    if (page.at + d >= IDS.length) page.finished = true;
    else if (page.at + d >= 0) page.at += d;
    show();
  };
  doc.querySelector(".nav-buttons").innerHTML = '<button class="nav-button">‹</button><button class="next nav-button">›</button><button class="close-button nav-button">×</button>';
  if (tiles) doc.querySelector(".ObservationsGrid").innerHTML = IDS.map((id) => `<div class="ObservationsGridItem"><a class="media photo" target="_blank" href="/observations/${id}"></a><a href="/observations/${id}">name</a></div>`).join("");
  doc.addEventListener("click", (e) => {
    if (e.target.matches(".nav-button.next")) step(1);
    else if (e.target.matches(".nav-button:not(.close-button)")) step(-1);
    else if (e.target.matches("a.media")) {
      e.preventDefault();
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
        if (m.type === "inatObservation") return { ok: true, info: Inat.observationInfo(Object.assign({}, OBS, { id: Number(m.id), ofvs: [] })) };
        if (m.type === "vision") return new Promise((r) => (vision[m.postId.split(":")[1]] = r));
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
  const at = () => IDS[page.at];
  const right = () => { press("ArrowRight"); return at(); };
  const answer = async (id, r) => { vision[id](r || { ok: true, data: ANSWER }); await sleep(10); };
  const v = async () => { press("v"); await sleep(350); }; // loads, runs, skips
  const card = () => { const c = doc.querySelector("fbv-card"); return c && cardRoot(c).textContent; };
  const note = () => { const b = doc.querySelector("fbv-bar"); return b ? b.shadowRoot.querySelector(".barnote").textContent : null; };
  const setting = (on) => { for (const f of listeners) f({ skipAhead: { newValue: on } }, "local"); };
  return { w, doc, page, vision, press, at, right, answer, v, card, note, setting };
}

test("v skips ahead; the answer comes back with the next →, then → goes on from there", async () => {
  const { w, page, at, right, answer, v, card } = await setup();
  try {
    await v();
    assert.equal(at(), "2", "moved on at once");
    assert.equal(card(), null, "without the card");
    await answer("1");
    assert.equal(at(), "2", "an answer never moves the page");
    page.draft = "half a comment";
    assert.equal(right(), "1", "→ opens the answer");
    assert.equal(page.draft, "", "a draft doesn't follow to another observation");
    assert.match(card(), /Observation 1\b/);
    assert.match(card(), /Panaeolus/);
    assert.equal(right(), "3", "2 isn't repeated");
    assert.equal(right(), "4", "and → is iNaturalist's own again");
  } finally {
    w.close();
  }
});

test("answers come in the order they finish, errors included; › works like →", async () => {
  const { w, doc, at, right, answer, v, card } = await setup();
  try {
    await v();
    await v();
    assert.equal(at(), "3");
    assert.equal(right(), "4", "nothing ready: the usual next");
    await answer("2", { ok: false, error: "fake failure" });
    await answer("1");
    doc.querySelector(".nav-button.next").click();
    assert.equal(at(), "2");
    assert.match(card(), /fake failure/);
    doc.querySelector(".nav-button.next").click();
    assert.equal(at(), "1");
  } finally {
    w.close();
  }
});

test("Codex on an answer that came back skips on to where you left off", async () => {
  const { w, at, press, right, answer, v } = await setup();
  try {
    await v();
    await answer("1");
    assert.equal(right(), "1");
    press("C", { shiftKey: true });
    assert.equal(at(), "3");
  } finally {
    w.close();
  }
});

test("the last observation waits for runs still going, and a second → moves on", async () => {
  const { w, page, at, right, answer, v, note } = await setup();
  try {
    await v();
    right();
    right();
    assert.equal(at(), "4");
    await sleep(1300); // loads by itself
    assert.match(note(), /1 running/);
    right();
    assert.equal(page.finished, false, "held");
    assert.match(note(), /Waiting for 1 answer\b/);
    await answer("1");
    assert.match(note(), /1 answer ready/);
    assert.equal(right(), "1");
    right();
    assert.equal(page.finished, true, "nothing left: iNaturalist's end of page");
    assert.equal(at(), "4");
  } finally {
    w.close();
  }

  const b = await setup();
  try {
    await b.v();
    b.right();
    b.right();
    b.right();
    assert.equal(b.page.finished, false);
    b.right();
    assert.equal(b.page.finished, true, "→ again moves on without the answer");
  } finally {
    b.w.close();
  }
});

test("a run started on the last observation stays there", async () => {
  const { w, page, at, right, answer, v, card } = await setup();
  try {
    right(); right(); right();
    await v();
    assert.equal(at(), "4");
    assert.equal(page.finished, false);
    assert.match(card(), /Observation 4\b/);
    await answer("4");
    right();
    assert.equal(page.finished, true, "its answer was seen, so nothing holds →");
  } finally {
    w.close();
  }
});

test("v then Shift+C before the observation loads runs both on it and skips once", async () => {
  const { w, press, at, right, vision, answer } = await setup();
  try {
    press("v");
    press("C", { shiftKey: true });
    await sleep(350);
    assert.equal(at(), "2");
    assert.deepEqual(Object.keys(vision), ["1"]);
    await answer("1");
    assert.equal(right(), "3", "Codex is still running on 1: not ready yet");
  } finally {
    w.close();
  }
});

test("a highlight still being looked up isn't taken for an answer", async () => {
  let found;
  const { w, doc, at, right, answer, press, vision } = await setup({ geocode: () => new Promise((r) => (found = r)) });
  try {
    w.FBVUi.trusted = () => true;
    const p = doc.createElement("p");
    p.textContent = "Mendocino";
    doc.querySelector(".ObservationModal").append(p);
    w.getSelection().selectAllChildren(p);
    press("v");
    await sleep(350);
    assert.equal(at(), "2");
    assert.equal(vision["1"], undefined);
    assert.equal(right(), "3", "still looking the place up");
    found({ ok: true, results: [{ label: "Mendocino, California", lat: 39.3, lng: -123.8 }] });
    await sleep(20);
    await answer("1");
    assert.equal(right(), "1");
  } finally {
    w.close();
  }
});

test("typing → in a text box is left alone", async () => {
  const { w, doc, at, press, answer, v } = await setup();
  try {
    await v();
    await answer("1");
    const box = doc.createElement("textarea");
    doc.querySelector(".ObservationModal").append(box);
    press("ArrowRight", { target: box });
    assert.equal(at(), "2");
  } finally {
    w.close();
  }
});

test("no skipping when it's turned off, or when the page has no grid to come back through", async () => {
  for (const opts of [{ stored: { skipAhead: false } }, { tiles: false }]) {
    const { w, at, v, card } = await setup(opts);
    try {
      await v();
      assert.equal(at(), "1");
      assert.match(card(), /Observation 1\b/);
    } finally {
      w.close();
    }
  }
});

test("an answer left by ‹, ← or a tile, then opened again, goes on as usual, however quickly", async () => {
  for (const wait of [0, 400]) {
    for (const leave of ["close", "tile", "‹", "←"]) {
      const { w, doc, at, press, right, answer, v } = await setup();
      try {
        right();
        await v(); // on 2
        await answer("2");
        assert.equal(right(), "2");
        await sleep(wait);
        const tile = (id) => doc.querySelector(`a.media[href="/observations/${id}"]`).click();
        if (leave === "close") {
          const modal = doc.querySelector(".ObservationModal");
          const parent = modal.parentElement;
          modal.remove();
          await sleep(wait);
          parent.append(modal);
          tile("2");
        } else if (leave === "tile") {
          tile("4");
          await sleep(wait);
          tile("2");
        } else {
          if (leave === "←") press("ArrowLeft");
          else doc.querySelector(".nav-button:not(.next)").click();
          assert.equal(at(), "1");
          await sleep(wait);
          assert.equal(right(), "2");
        }
        await sleep(wait);
        assert.equal(at(), "2");
        assert.equal(right(), "3", `${leave}, ${wait} ms`);
      } finally {
        w.close();
      }
    }
  }
});

test("answers that are also next in line aren't opened twice", async () => {
  const { w, press, at, right, answer, v } = await setup();
  try {
    right();
    await v(); // 2
    await v(); // 3
    for (let i = 0; i < 3; i++) press("ArrowLeft");
    assert.equal(at(), "1");
    await answer("3");
    await answer("2");
    assert.equal(right(), "3");
    assert.equal(right(), "2");
    assert.equal(right(), "4", "both have been seen");
  } finally {
    w.close();
  }

  const b = await setup();
  try {
    b.right(); b.right(); b.right();
    await b.v(); // 4, the last: stays there
    b.press("ArrowLeft");
    await b.answer("4");
    assert.equal(b.right(), "4");
    b.right();
    assert.equal(b.page.finished, true, "the last one, once");
  } finally {
    b.w.close();
  }
});

test("turned off while a run is going: → is iNaturalist's own, and the answer is still on its observation", async () => {
  const { w, press, at, right, answer, v, card, note, setting } = await setup();
  try {
    await v();
    await sleep(1300);
    assert.match(note(), /1 running/);
    setting(false);
    assert.equal(note(), "");
    await answer("1");
    assert.equal(right(), "3");
    press("ArrowLeft");
    press("ArrowLeft");
    await sleep(400);
    assert.equal(at(), "1");
    assert.match(card(), /Panaeolus/);
  } finally {
    w.close();
  }
});
