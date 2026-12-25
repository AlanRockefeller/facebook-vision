// The options page's place lists, with a fake browser.storage that another writer
// (a result card) changes while the page is open.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const EXT = path.join(__dirname, "../extension");
const tick = () => new Promise((r) => setTimeout(r, 10));

function setup(initial) {
  const html = fs.readFileSync(path.join(EXT, "options.html"), "utf8").replace(/<script[^>]*><\/script>/g, "");
  const w = new JSDOM(html, { url: "moz-extension://test/options.html", runScripts: "outside-only" }).window;
  const data = structuredClone(initial);
  const listeners = [];
  const clone = (v) => (v === undefined ? undefined : structuredClone(v));
  const local = {
    get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, clone(data[k])])),
    set: async (obj) => {
      const changes = {};
      for (const [k, v] of Object.entries(obj)) {
        changes[k] = { oldValue: clone(data[k]), newValue: clone(v) };
        data[k] = clone(v);
      }
      for (const l of listeners) l(changes, "local");
    },
  };
  w.browser = {
    storage: { local, onChanged: { addListener: (f) => listeners.push(f) } },
    runtime: { sendMessage: async () => ({ ok: false, error: "no helper in tests" }) },
  };
  w.eval(fs.readFileSync(path.join(EXT, "options.js"), "utf8"));
  return { w, doc: w.document, data, local };
}

const A = { label: "Santa Cruz", lat: 36.97, lng: -122.03 };
const B = { label: "Eugene", lat: 44.05, lng: -123.09 };

test("removing a place keeps one a card saved after the page opened, and unsaved edits", async () => {
  const { doc, data, local } = setup({ visionKey: "stored-key", savedPlaces: [A], groupPlaces: { g1: { label: "Marin", lat: 38, lng: -122.6, name: "Marin fungi" } } });
  await tick();
  const skip = doc.getElementById("skipAhead");
  assert.equal(skip.checked, true, "skipping ahead is on until turned off");
  skip.click();
  await tick();
  assert.equal(data.skipAhead, false);
  doc.getElementById("key").value = "typed-but-not-saved";

  await local.set({ savedPlaces: [A, B] }); // a result card saves B
  await tick();
  assert.match(doc.getElementById("saved").textContent, /Eugene/, "list updates live");

  const removeA = [...doc.querySelectorAll("#saved li")].find((li) => /Santa Cruz/.test(li.textContent)).querySelector("button");
  removeA.click();
  await tick();
  assert.deepEqual(data.savedPlaces, [B]);
  assert.equal(doc.getElementById("key").value, "typed-but-not-saved");

  await local.set({ groupPlaces: Object.assign({}, data.groupPlaces, { g2: { label: "Eugene", lat: 44, lng: -123, name: "PNW" } }) });
  await tick();
  [...doc.querySelectorAll("#groups li")].find((li) => /Marin/.test(li.textContent)).querySelector("button").click();
  await tick();
  assert.deepEqual(Object.keys(data.groupPlaces), ["g2"]);
});
