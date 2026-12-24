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

const windows = [];
test.after(() => windows.forEach((w) => w.close())); // stops the Codex runs' timers

function setup({ geocode, stored, site } = {}) {
  const w = new JSDOM(HTML, { url: "https://www.facebook.com/", runScripts: "outside-only" }).window;
  windows.push(w);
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
  const core = w.FBVCore.makeCore(site || {});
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

const click = (w, el, detail) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true, detail }));

test("the button reads the highlight on mouse-down and keeps the page's selection", async () => {
  const { w, core, st, vision, lookups, highlight } = setup();
  w.FBVUi.trusted = () => true; // jsdom's events are never trusted; a real press is
  const bar = w.FBVUi.createBar(st, core.act);
  w.document.body.append(bar.host);
  const [v] = bar.host.shadowRoot.querySelectorAll(".split button");
  highlight("text", "Santa Cruz");
  const down = new w.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
  v.dispatchEvent(down);
  assert.ok(down.defaultPrevented, "the press doesn't collapse the selection");
  w.getSelection().removeAllRanges(); // even if the browser clears it anyway
  click(w, v, 1);
  await settle();
  assert.deepEqual(lookups, ["Santa Cruz"]);
  assert.equal(vision[0].msg.place.source, "highlight");
});

test("a click a page script made never sends the highlight", async () => {
  const { w, core, st, vision, lookups, highlight } = setup();
  const bar = w.FBVUi.createBar(st, core.act);
  w.document.body.append(bar.host);
  const [v] = bar.host.shadowRoot.querySelectorAll(".split button");
  highlight("text", "Santa Cruz");
  v.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  click(w, v, 1);
  await settle();
  assert.deepEqual(lookups, []);
  assert.equal(vision.length, 1, "it still runs, as before, without the highlight");
  assert.equal(vision[0].msg.place, null);
});

test("a keyboard press reads the selection now, not an abandoned mouse press", async () => {
  const { w, core, st, vision, lookups, highlight } = setup();
  w.FBVUi.trusted = () => true;
  const bar = w.FBVUi.createBar(st, core.act);
  w.document.body.append(bar.host);
  const [v] = bar.host.shadowRoot.querySelectorAll(".split button");
  highlight("text", "Santa Cruz");
  v.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })); // released elsewhere: no click
  w.getSelection().removeAllRanges();
  click(w, v, 0); // Enter or Space
  await settle();
  assert.deepEqual(lookups, []);
  assert.equal(vision[0].msg.place, null);
});

test("Vision then Codex with the same highlight share one lookup, and both run", async () => {
  let release;
  const { w, core, st, vision, lookups, highlight } = setup({ geocode: () => new Promise((r) => (release = r)) });
  let connects = 0;
  w.browser.runtime.connect = () => {
    connects++;
    return { onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} };
  };
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  core.act.clickTool(st, "codex", core.act.highlightedText(st));
  await settle();
  release({ ok: true, results: [{ label: "Santa Cruz, California", lat: 36.97, lng: -122.03 }] });
  await settle();
  assert.deepEqual(lookups, ["Santa Cruz"]);
  assert.equal(vision.length, 1);
  assert.equal(vision[0].msg.place.label, "Santa Cruz, California");
  assert.equal(connects, 1, "Codex ran too");
});

test("the lookup's progress doesn't wipe what you're typing in the Place box", async () => {
  let release;
  const { core, st, highlight, card } = setup({ geocode: () => new Promise((r) => (release = r)) });
  core.showCard(st);
  const input = card().querySelector('input[aria-label="Place"]');
  input.value = "Monterey";
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "codex", core.act.highlightedText(st));
  await settle();
  assert.match(card().textContent, /Looking up your highlight/);
  assert.equal(card().querySelector('input[aria-label="Place"]'), input, "same editor");
  assert.equal(input.value, "Monterey");
  release({ ok: true, results: [] });
  await settle();
  assert.match(card().textContent, /Couldn't find your highlight/);
  assert.equal(input.value, "Monterey");
});

test("picking another match honours the save and group boxes", async () => {
  const results = [
    { label: "Santa Cruz de Tenerife, Spain", lat: 28.46, lng: -16.25 },
    { label: "Santa Cruz, California", lat: 36.97, lng: -122.03 },
  ];
  const { w, core, st, highlight, card } = setup({ geocode: () => ({ ok: true, results }) });
  const saved = [];
  w.browser.storage.local.set = async (o) => { saved.push(o); };
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "codex", core.act.highlightedText(st));
  await settle();
  const saveBox = [...card().querySelectorAll("label")].find((l) => /saved places/.test(l.textContent)).querySelector("input");
  saveBox.checked = true;
  [...card().querySelectorAll(".alts button")].find((b) => /California/.test(b.textContent)).click();
  await settle();
  assert.equal(st.place.label, "Santa Cruz, California");
  assert.ok(saved.some((o) => o.savedPlaces && o.savedPlaces.some((x) => x.label === "Santa Cruz, California")), "added to saved places");
});

test("the same highlight clicked again after its lookup failed is looked up again", async () => {
  let answer = { ok: false, error: "offline" };
  const { core, st, lookups, highlight, card } = setup({ geocode: () => answer });
  highlight("text", "Santa Cruz");
  await core.act.clickTool(st, "codex", core.act.highlightedText(st));
  assert.match(card().textContent, /Couldn't look up your highlight “Santa Cruz” \(offline\)/);
  answer = { ok: true, results: [{ label: "Santa Cruz, California", lat: 36.97, lng: -122.03 }] };
  await core.act.clickTool(st, "codex", core.act.highlightedText(st));
  assert.deepEqual(lookups, ["Santa Cruz", "Santa Cruz"]);
  assert.equal(st.place.label, "Santa Cruz, California");
});

test("a highlighted Codex press re-runs a Codex run that started without its place", async () => {
  let release;
  const { w, core, st, highlight } = setup({ geocode: () => new Promise((r) => (release = r)) });
  const starts = [];
  w.browser.runtime.connect = () => ({
    onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() {},
    postMessage: (m) => { if (m.type === "start") starts.push(m.context.place); },
  });
  highlight("text", "Santa Cruz");
  const text = core.act.highlightedText(st);
  core.act.clickTool(st, "codex", text); // looking up...
  core.act.clickTool(st, "codex", null); // ...while another press starts Codex on no place
  await settle();
  assert.deepEqual(starts, [""]);
  release({ ok: true, results: [{ label: "Santa Cruz, California", lat: 36.97, lng: -122.03 }] });
  await settle();
  assert.deepEqual(starts, ["", "Santa Cruz, California"], "run again with the highlighted place");
  core.act.clickTool(st, "codex", null);
  await settle();
  assert.equal(starts.length, 2, "a plain press on a running Codex doesn't restart it");
});

test("a lookup that never answers gives up, and the run goes ahead", async () => {
  const { core, st, vision, highlight, card } = setup({ geocode: () => new Promise(() => {}), site: { lookupMs: 30 } });
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await new Promise((r) => setTimeout(r, 60));
  await settle();
  assert.equal(vision.length, 1);
  assert.equal(vision[0].msg.place, null);
  assert.match(card().textContent, /no answer in time/);
});

test("Codex re-runs for a highlighted press even when an earlier lookup already set that place", async () => {
  const { w, core, st, vision, highlight } = setup();
  const starts = [];
  w.browser.runtime.connect = () => ({
    onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() {},
    postMessage: (m) => { if (m.type === "start") starts.push(m.context.place); },
  });
  core.act.clickTool(st, "codex", null);
  await settle();
  highlight("text", "Santa Cruz");
  await core.act.clickTool(st, "vision", core.act.highlightedText(st));
  assert.equal(vision[0].msg.place.source, "highlight");
  await core.act.clickTool(st, "codex", core.act.highlightedText(st));
  await settle();
  assert.deepEqual(starts, ["", "Santa Cruz, California, United States"]);
});

test("cancelling Codex also retires a highlighted Codex press still being looked up", async () => {
  let release;
  const { w, core, st, highlight } = setup({ geocode: () => new Promise((r) => (release = r)) });
  let connects = 0;
  w.browser.runtime.connect = () => {
    connects++;
    return { onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} };
  };
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "codex", core.act.highlightedText(st));
  core.act.clickTool(st, "codex", null);
  await settle();
  assert.equal(connects, 1);
  core.act.cancelCodex(st);
  release({ ok: true, results: [{ label: "Santa Cruz, California", lat: 36.97, lng: -122.03 }] });
  await settle();
  assert.equal(connects, 1, "no hidden start after Cancel");
  assert.equal(st.codex.status, "idle");
});

test("a slow group-place save doesn't take the card back from a newer highlight", async () => {
  const { w, core, st, highlight } = setup();
  let saved;
  w.browser.storage.local.set = () => new Promise((r) => (saved = r));
  const saving = core.act.setPlace(st, { label: "Marin", lat: 38, lng: -122.6, source: "typed" }, { group: true });
  highlight("text", "Santa Cruz");
  await core.act.clickTool(st, "codex", core.act.highlightedText(st));
  saved();
  await saving;
  assert.equal(st.place.source, "highlight");
});

test("the button uses its own post element, even when the post's state points at another", async () => {
  const { w, core, st, lookups, highlight } = setup();
  w.FBVUi.trusted = () => true;
  st.unit = w.document.createElement("div"); // e.g. the same post in a popup that has closed
  const bar = w.FBVUi.createBar(st, core.act, w.document.getElementById("post"));
  w.document.body.append(bar.host);
  const [v] = bar.host.shadowRoot.querySelectorAll(".split button");
  highlight("text", "Santa Cruz");
  v.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  click(w, v, 1);
  await settle();
  assert.deepEqual(lookups, ["Santa Cruz"]);
});

test("removing a photo restarts Codex without retiring a highlighted press still being looked up", async () => {
  let release;
  const { w, core, st, highlight } = setup({ geocode: () => new Promise((r) => (release = r)) });
  st.info.photos = ["https://scontent.fbcdn.net/a.jpg", "https://scontent.fbcdn.net/b.jpg"];
  const starts = [];
  w.browser.runtime.connect = () => ({
    onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() {},
    postMessage: (m) => { if (m.type === "start") starts.push(m.context.place); },
  });
  core.act.clickTool(st, "codex", null);
  await settle();
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "codex", core.act.highlightedText(st));
  core.act.editPhotos(st, 1);
  await new Promise((r) => setTimeout(r, 1100)); // the photo timer restarts Codex on the old place
  release({ ok: true, results: [{ label: "Santa Cruz, California", lat: 36.97, lng: -122.03 }] });
  await settle();
  assert.equal(starts[starts.length - 1], "Santa Cruz, California", "the highlighted press still gets its place");
});

test("a failed lookup doesn't stop a slow group save from making the post follow its group", async () => {
  const { w, core, st, highlight } = setup({ geocode: () => ({ ok: true, results: [] }) });
  let saved;
  w.browser.storage.local.set = () => new Promise((r) => (saved = r));
  const saving = core.act.setPlace(st, { label: "Marin", lat: 38, lng: -122.6, source: "typed" }, { group: true });
  highlight("text", "Santa Cruz");
  await core.act.clickTool(st, "codex", core.act.highlightedText(st));
  saved();
  await saving;
  assert.equal(st.place.source, "group");
});

test("a slow “Use for Vision” lookup doesn't override a newer highlight", async () => {
  const pending = {};
  const { core, st, vision, highlight } = setup({ geocode: (q) => new Promise((r) => (pending[q] = r)) });
  core.act.useCodexPlace(st, "Monterey", null); // Codex's guess, looking up
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await settle();
  pending.Monterey({ ok: true, results: [{ label: "Monterey, California", lat: 36.6, lng: -121.9 }] });
  await settle();
  pending["Santa Cruz"]({ ok: true, results: [{ label: "Santa Cruz, California", lat: 36.97, lng: -122.03 }] });
  await settle();
  assert.equal(st.place.label, "Santa Cruz, California");
  assert.equal(vision.length, 1);
  assert.equal(vision[0].msg.place.label, "Santa Cruz, California");
});

test("“Use for Vision” clicked while a highlight is looked up is the newer choice and wins", async () => {
  const pending = {};
  const { core, st, vision, highlight } = setup({ geocode: (q) => new Promise((r) => (pending[q] = r)) });
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await settle();
  core.act.useCodexPlace(st, "Monterey", null);
  await settle();
  pending["Santa Cruz"]({ ok: true, results: [{ label: "Santa Cruz, California", lat: 36.97, lng: -122.03 }] });
  await settle();
  pending.Monterey({ ok: true, results: [{ label: "Monterey, California", lat: 36.6, lng: -121.9 }] });
  await settle();
  assert.equal(st.place.label, "Monterey, California");
  assert.equal(st.place.source, "codex");
  assert.equal(vision.length, 0, "the retired highlighted press doesn't start Vision");
});

test("the × in an empty-placed box retires a highlight still being looked up", async () => {
  let release;
  const { core, st, vision, highlight, card } = setup({ geocode: () => new Promise((r) => (release = r)) });
  highlight("text", "Santa Cruz");
  core.act.clickTool(st, "vision", core.act.highlightedText(st));
  await settle();
  assert.match(card().textContent, /Looking up your highlight/);
  card().querySelector('input[aria-label="Place"]').value = "Mar";
  card().querySelector(".field .clear").click();
  assert.doesNotMatch(card().textContent, /Looking up your highlight/);
  release({ ok: true, results: [{ label: "Santa Cruz", lat: 36.97, lng: -122.03 }] });
  await settle();
  assert.equal(st.place, null, "the late answer sets no place");
  assert.equal(st.placeCleared, false, "the group's place can still apply");
  assert.equal(vision.length, 0);
  assert.equal(card().querySelector('input[aria-label="Place"]').value, "");
});
