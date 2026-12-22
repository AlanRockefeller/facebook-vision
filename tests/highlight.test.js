// A place highlighted in the post goes with the Vision or Codex click: looked up
// first, so the first Vision request carries it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { captureCards, cardRoot } = require("./card-root");
const { JSDOM } = require("jsdom");

const EXT = path.join(__dirname, "../extension");
const SCRIPTS = ["lib/vision-view.js", "content/ui.js", "content/core.js"].map((f) => fs.readFileSync(path.join(EXT, f), "utf8"));
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

const HTML = `<!DOCTYPE html><body>
  <div id="post"><p id="text">Found these under oaks near Santa Cruz yesterday.</p>
    <pre id="multi">Line one
Line two</pre><p id="coords">36.97, -122.03</p><p id="nowhere">Atlantis Deep</p></div>
  <div id="other"><p id="elsewhere">Marin County</p></div>
</body>`;

function setup({ geocode, stored } = {}) {
  const w = new JSDOM(HTML, { url: "https://www.facebook.com/", runScripts: "outside-only" }).window;
  const vision = [];
  const lookups = [];
  geocode = geocode || ((q) => ({ ok: true, results: [{ label: q + ", California, United States", lat: 36.97, lng: -122.03 }] }));
  w.browser = {
    storage: { local: { get: async () => structuredClone(stored || {}), set: async () => {} }, onChanged: { addListener() {} } },
    runtime: {
      sendMessage: (m) => {
        if (m.type === "vision") return new Promise((resolve) => vision.push({ msg: m, resolve }));
        if (m.type === "geocode") {
          lookups.push(m.q);
          return Promise.resolve(geocode(m.q));
        }
        return Promise.resolve();
      },
      connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
    },
  };
  captureCards(w);
  for (const src of SCRIPTS) w.eval(src);
  const core = w.FBVCore.makeCore({});
  const unit = w.document.getElementById("post");
  const st = core.newState({ postId: "fb:1", photos: ["https://scontent.fbcdn.net/a.jpg"], date: "2026-12-01", text: "", comments: [], groupId: "g1" }, unit);
  // Highlight part of an element's text, as dragging the mouse over it would.
  const highlight = (id, part) => {
    const node = w.document.getElementById(id);
    const range = w.document.createRange();
    if (part == null) range.selectNodeContents(node);
    else {
      const at = node.firstChild.data.indexOf(part);
      assert.ok(at >= 0, part);
      range.setStart(node.firstChild, at);
      range.setEnd(node.firstChild, at + part.length);
    }
    const sel = w.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  };
  const card = () => cardRoot(w.document.querySelector("fbv-card"));
  return { w, core, st, vision, lookups, highlight, card };
}

test("a highlight in the post becomes the place of the first Vision request", async () => {
  const { core, st, vision, lookups, highlight, card } = setup();
  highlight("text", "Santa Cruz");
  const text = core.act.highlightedText(st);
  assert.equal(text, "Santa Cruz");
  core.act.clickTool(st, "vision", text);
  await settle();
  assert.deepEqual(lookups, ["Santa Cruz"]);
  assert.equal(vision.length, 1, "one request, not one without the place and another with it");
  assert.equal(vision[0].msg.place.label, "Santa Cruz, California, United States");
  assert.equal(st.place.source, "highlight");
  assert.match(card().textContent, /from your highlight/);
  assert.match(card().textContent, /You highlighted “Santa Cruz”/);
});

test("other matches for an ambiguous highlight are one click away", async () => {
  const results = [
    { label: "Santa Cruz de Tenerife, Spain", lat: 28.46, lng: -16.25 },
    { label: "Santa Cruz, California, United States", lat: 36.97, lng: -122.03 },
  ];
  const { core, st, vision, highlight, card } = setup({ geocode: () => ({ ok: true, results }) });
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await settle();
  assert.equal(vision[0].msg.place.label, "Santa Cruz de Tenerife, Spain", "the top match goes first");
  vision[0].resolve({ ok: true, data: { answer: "Tenerife" } });
  await settle();
  const pick = [...card().querySelectorAll(".alts button")].find((b) => /California/.test(b.textContent));
  assert.ok(pick, "the other match is offered");
  pick.click();
  await settle();
  assert.equal(vision.length, 2, "picking it asks Vision again");
  assert.equal(vision[1].msg.place.label, "Santa Cruz, California, United States");
  assert.equal(card().querySelector(".alts"), null, "the offer goes once a place is picked");
});

test("stray highlights are ignored: outside the post, several lines, too long, too short", () => {
  const { w, core, st, highlight } = setup();
  highlight("elsewhere");
  assert.equal(core.act.highlightedText(st), null, "outside the post");
  highlight("multi");
  assert.equal(core.act.highlightedText(st), null, "over more than one line");
  w.document.getElementById("text").textContent = "x".repeat(101);
  highlight("text");
  assert.equal(core.act.highlightedText(st), null, "more than 100 characters");
  highlight("text", "x");
  assert.equal(core.act.highlightedText(st), null, "one character");
  w.getSelection().removeAllRanges();
  assert.equal(core.act.highlightedText(st), null, "nothing highlighted");
});

test("highlighted coordinates are used as they are, without a lookup", async () => {
  const { core, st, vision, lookups, highlight } = setup();
  highlight("coords");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await settle();
  assert.deepEqual(lookups, []);
  assert.deepEqual([vision[0].msg.place.lat, vision[0].msg.place.lng], [36.97, -122.03]);
});

test("a highlight that isn't on the map leaves the place as it was and still runs Vision", async () => {
  const stored = { groupPlaces: { g1: { label: "Marin", lat: 38, lng: -122.6 } } };
  const { core, st, vision, highlight, card } = setup({ geocode: () => ({ ok: true, results: [] }), stored });
  await settle();
  highlight("nowhere");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await settle();
  assert.equal(vision.length, 1);
  assert.equal(vision[0].msg.place.label, "Marin", "the group's place is kept");
  assert.match(card().textContent, /Couldn't find your highlight “Atlantis Deep” on the map/);
});

test("highlighting a place after Vision answered asks again once, with the new place", async () => {
  const { core, st, vision, highlight } = setup();
  core.act.clickTool(st, "vision", null);
  await settle();
  vision[0].resolve({ ok: true, data: { answer: "no place" } });
  await settle();
  assert.equal(vision[0].msg.place, null);
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await settle();
  assert.equal(vision.length, 2);
  assert.equal(vision[1].msg.place.source, "highlight");
});

test("a place set by hand while the highlight is looked up wins", async () => {
  let release;
  const { core, st, vision, highlight } = setup({ geocode: () => new Promise((r) => (release = r)) });
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await settle();
  await core.act.setPlace(st, { label: "Typed place", lat: 1, lng: 2, source: "typed" });
  release({ ok: true, results: [{ label: "Santa Cruz", lat: 36.97, lng: -122.03 }] });
  await settle();
  assert.equal(st.place.label, "Typed place");
  assert.equal(vision.length, 0, "the superseded click doesn't run");
});

test("the button reads the highlight on mouse-down and keeps the page's selection", async () => {
  const { w, core, st, vision, lookups, highlight } = setup();
  const bar = w.FBVUi.createBar(st, core.act);
  w.document.body.append(bar.host);
  const [v] = bar.host.shadowRoot.querySelectorAll(".split button");
  highlight("text", "Santa Cruz");
  const down = new w.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
  v.dispatchEvent(down);
  assert.ok(down.defaultPrevented, "the press doesn't collapse the selection");
  w.getSelection().removeAllRanges(); // even if the browser clears it anyway
  v.click();
  await settle();
  assert.deepEqual(lookups, ["Santa Cruz"]);
  assert.equal(vision[0].msg.place.source, "highlight");
});
