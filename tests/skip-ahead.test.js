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
        if (m.type === "localUp") return { up: page.local };
        if (m.type === "vision") {
          sent.push(m.postId.split(":")[1] + (m.localOnly ? " here" : ""));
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

test("an answer left by a tile, then opened again, goes on as usual; left by ‹ or ←, → returns to it and goes on from there", async () => {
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
          assert.equal(at(), "3", "the one you were on when the answer came");
          await sleep(wait);
          assert.equal(right(), "2");
        }
        await sleep(wait);
        assert.equal(at(), "2");
        assert.equal(right(), leave === "‹" || leave === "←" ? "4" : "3", `${leave}, ${wait} ms`);
      } finally {
        w.close();
      }
    }
  }
});

test("answers seen on the way back aren't opened again", async () => {
  const { w, page, press, at, right, answer, v } = await setup();
  try {
    right();
    await v(); // 2
    await v(); // 3
    for (let i = 0; i < 3; i++) press("ArrowLeft");
    assert.equal(at(), "1");
    await answer("3");
    await answer("2");
    assert.equal(right(), "2");
    assert.equal(right(), "3");
    assert.equal(right(), "4", "both have been seen");
    right();
    assert.equal(page.finished, true);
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

test("a run Vision turns away for now doesn't come back until it's answered", async () => {
  const { w, at, right, answer, v, vision, note } = await setup();
  try {
    await v();
    await sleep(2000); // the next observation's button is up
    for (let n = 0; n < 6; n++) {
      const was = vision["1"];
      await answer("1", { ok: false, error: "too many photos", retryIn: 0.01, limited: true });
      assert.match(note(), /1 running/);
      while (vision["1"] === was) await sleep(20);
    }
    assert.equal(at(), "2");
    assert.equal(right(), "3", "→ is still the usual next");
    await answer("1");
    assert.equal(right(), "1");
  } finally {
    w.close();
  }
});

test("answers from an earlier page of results come back on a later one", async () => {
  const { w, doc, page, press, at, right, answer, v, card, note, results } = await setup();
  try {
    await v(); // 1
    await v(); // 2
    await v(); // 3
    results(["5", "6", "7"]);
    await sleep(1300);
    assert.equal(right(), "6", "nothing ready: the usual next");
    for (let i = 0; i < 100 && note() === null; i++) await sleep(50); // its button is up
    assert.match(note(), /3 running/);
    await answer("2");
    assert.equal(at(), "6", "an answer never moves the page");
    assert.match(note(), /1 answer ready/);
    page.draft = "half a comment";
    assert.equal(right(), "2");
    assert.equal(page.draft, "", "a draft doesn't follow to another observation");
    assert.match(card(), /Observation 2\b/);
    assert.match(card(), /Panaeolus/);
    press("ArrowLeft");
    assert.equal(at(), "6", "back to where you were");
    doc.querySelector(".nav-button:not(.next)").click();
    assert.equal(at(), "5");
    press("ArrowLeft");
    assert.equal(at(), "4", "and on into the earlier page");
    for (const id of ["5", "6", "2"]) assert.equal(right(), id);
    await answer("1");
    assert.equal(right(), "1", "a second one straight after");
    press("C", { shiftKey: true });
    assert.equal(at(), "7", "Codex on it goes on from where you left off");
    await answer("3");
    assert.equal(right(), "3");
    assert.equal(page.finished, false);
    right(); // Codex is still running on 1: held once
    right();
    assert.equal(page.finished, true, "7 was the last of the page, and isn't repeated");
  } finally {
    w.close();
  }
});

test("without iNaturalist's handlers, answers from an earlier page don't come back, and → is as usual", async () => {
  const { w, at, right, answer, v, results } = await setup({ react: false });
  try {
    await v();
    results(["5", "6", "7"]);
    await answer("1");
    assert.equal(at(), "5");
    assert.equal(right(), "6");
    assert.equal(right(), "7");
  } finally {
    w.close();
  }
});

test("← and → go through what you've seen, in that order, answers and others mixed", async () => {
  const { w, press, at, right, answer, v, card, note } = await setup();
  const left = () => { press("ArrowLeft"); return at(); };
  try {
    await v(); // 1, on to 2
    await sleep(1300);
    await answer("1");
    assert.equal(right(), "1");
    assert.equal(right(), "3");
    assert.equal(left(), "1", "the answer, seen just before");
    assert.match(card(), /Panaeolus/);
    assert.equal(left(), "2");
    assert.equal(card(), null, "nothing run on it");
    assert.equal(left(), "1", "before the first: the page's own order");
    assert.equal(right(), "2");
    assert.equal(right(), "3");
    assert.equal(right(), "4");
  } finally {
    w.close();
  }
});

test("an answer that comes while you've gone back waits for the end; v from there goes on one step", async () => {
  const { w, press, at, right, answer, v, note } = await setup();
  const left = () => { press("ArrowLeft"); return at(); };
  try {
    await v(); // 1
    right();
    assert.equal(at(), "3");
    await sleep(1300);
    assert.equal(left(), "2");
    for (let i = 0; i < 100 && note() === null; i++) await sleep(50);
    await answer("1");
    assert.match(note(), /1 answer ready, once →/);
    await v(); // 2
    assert.equal(at(), "3");
    assert.equal(right(), "1");
    assert.equal(right(), "4");
  } finally {
    w.close();
  }
});

test("a tile you open goes to the end of what you've seen", async () => {
  const { w, doc, press, at, right } = await setup();
  try {
    right();
    doc.querySelector('a.media[href="/observations/4"]').click();
    press("ArrowLeft");
    assert.equal(at(), "2");
    press("ArrowLeft");
    assert.equal(at(), "1");
    press("ArrowLeft");
    assert.equal(at(), "1", "nothing before it");
    assert.equal(right(), "2");
    assert.equal(right(), "4");
  } finally {
    w.close();
  }
});

test("observations reached by ← before the first one are still there from a later page", async () => {
  const { w, doc, press, at, setting, results } = await setup();
  const left = () => { press("ArrowLeft"); return at(); };
  try {
    setting(false); // so that 4 is the first one seen
    doc.querySelector('a.media[href="/observations/4"]').click();
    setting(true);
    assert.equal(left(), "3");
    assert.equal(left(), "2");
    for (const id of ["3", "4"]) { press("ArrowRight"); assert.equal(at(), id); }
    results(["5", "6"]);
    await sleep(1300);
    for (const id of ["4", "3", "2"]) assert.equal(left(), id);
  } finally {
    w.close();
  }
});

test("← before the first one keeps the trail to 200", async () => {
  const { w, press, at, right, results } = await setup();
  try {
    results(Array.from({ length: 230 }, (_, i) => String(1000 + i)));
    for (let i = 1; i < 230; i++) right();
    assert.equal(at(), "1229");
    for (let i = 0; i < 209; i++) press("ArrowLeft"); // 199 along the trail, 10 before it
    assert.equal(at(), "1020");
    results(["5", "6"]); // from here only the trail leads to them
    await sleep(1300);
    let n = 0;
    for (let last = null; last !== at(); n++) { last = at(); press("ArrowLeft"); }
    assert.equal(at(), "1021", "5 took the place of the oldest");
    assert.equal(n, 200);
  } finally {
    w.close();
  }
});

test("one that can't be opened any more is passed over in the same press, and a waiting answer stays", async () => {
  const { w, doc, press, at, right, answer, v, results } = await setup();
  try {
    await v(); // 1
    right(); // 3
    right(); // 4
    results(["5", "6"]);
    await sleep(1300);
    for (const id of ["3", "4"]) doc.dispatchEvent(new w.CustomEvent("fbv-drop", { detail: id }));
    press("ArrowLeft");
    assert.equal(at(), "2");
    assert.equal(right(), "5");
    await answer("1");
    assert.equal(right(), "1");
  } finally {
    w.close();
  }
});

test("a waiting answer outlasts any number of others seen; the trail holds 200", async () => {
  const { w, doc, press, at, right, answer, v, results } = await setup();
  try {
    await v(); // 1
    const ids = Array.from({ length: 310 }, (_, i) => String(1000 + i));
    results(ids);
    let dropped = 0;
    doc.addEventListener("fbv-drop", () => dropped++);
    for (let i = 1; i < ids.length; i++) right();
    assert.equal(at(), "1309");
    assert.ok(dropped >= 100, `${dropped} let go`);
    results(["5", "6"]);
    await sleep(1300);
    await answer("1");
    assert.equal(right(), "1");
    let n = 0;
    for (let last = null; last !== at(); n++) { last = at(); press("ArrowLeft"); }
    assert.equal(n, 200, "199 steps, and one that leads nowhere");
  } finally {
    w.close();
  }
});
