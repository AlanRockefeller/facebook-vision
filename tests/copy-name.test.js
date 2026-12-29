// The copy icon left of each name on the card: it copies the name, and on iNaturalist
// also puts it in the ID form's species box; Identify's form is opened if it's closed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { captureCards, cardRoot } = require("./card-root");
const Inat = require("../extension/lib/inat.js");

const EXT = path.join(__dirname, "../extension");
const SCRIPTS = ["lib/inat.js", "lib/vision-view.js", "content/ui.js", "content/core.js", "content/inat-main.js"];
const OBS = JSON.parse(fs.readFileSync(path.join(__dirname, "data/inat-observation.json"), "utf8"));
const ANSWER = require("./data/vision-answer.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FORM = (cls = "") => `<form class="IdentificationForm ${cls}"><div class="ac-chooser"><input type="search" name="taxon_name"><span class="searchclear"></span></div><input type="hidden" name="taxon_id"><textarea></textarea></form>`;

// iNaturalist's picker: Save posts `picked`, which typing over the text doesn't reset; only × does.
function picker(form) {
  const p = { picked: null, searched: [] };
  const box = form.querySelector("[name=taxon_name]");
  const id = form.querySelector("[name=taxon_id]");
  p.pick = (taxon) => { p.picked = taxon; box.value = taxon.name; id.value = taxon.id; };
  form.querySelector(".searchclear").addEventListener("click", () => { p.picked = null; box.value = ""; id.value = ""; });
  box.addEventListener("input", () => p.searched.push(box.value));
  return p;
}

const windows = [];
test.after(() => { for (const w of windows) w.close(); });

test("a name replaces the taxon already picked, so Save can't post the old one", () => {
  const w = new JSDOM(`<body>${FORM()}</body>`).window;
  windows.push(w);
  const form = w.document.querySelector("form");
  const p = picker(form);
  p.pick({ id: 100, name: "Russula" });
  assert.equal(Inat.fillTaxonName(w.document, "Tricholoma argyraceum"), true);
  const box = form.querySelector("[name=taxon_name]");
  assert.equal(box.value, "Tricholoma argyraceum");
  assert.equal(p.picked, null);
  assert.deepEqual(p.searched, ["Tricholoma argyraceum"], "iNaturalist looks it up as if typed");
  assert.equal(w.document.activeElement, box);
});

test("a × that redraws the boxes: the name goes in the new one", () => {
  const w = new JSDOM(`<body>${FORM()}</body>`).window;
  windows.push(w);
  const form = w.document.querySelector("form");
  picker(form).pick({ id: 100, name: "Russula" });
  form.querySelector(".searchclear").addEventListener("click", () => {
    for (const el of form.querySelectorAll("input")) {
      const fresh = el.cloneNode();
      fresh.value = "";
      el.replaceWith(fresh);
    }
  });
  assert.equal(Inat.fillTaxonName(w.document, "Tricholoma argyraceum"), true);
  assert.equal(form.querySelector("[name=taxon_name]").value, "Tricholoma argyraceum");
  assert.equal(form.querySelector("[name=taxon_id]").value, "");
});

test("a picked taxon that can't be cleared is left alone, text and all", () => {
  const w = new JSDOM(`<body>${FORM()}</body>`).window;
  windows.push(w);
  const form = w.document.querySelector("form");
  picker(form).pick({ id: 100, name: "Russula" });
  form.querySelector(".searchclear").remove();
  assert.equal(Inat.fillTaxonName(w.document, "Tricholoma argyraceum"), false);
  assert.equal(form.querySelector("[name=taxon_name]").value, "Russula");
});

test("no ID form open: nothing is filled", () => {
  const w = new JSDOM(`<body>${FORM("collapse")}</body>`).window;
  windows.push(w);
  assert.equal(Inat.fillTaxonName(w.document, "Russula"), false);
  assert.equal(w.document.querySelector("[name=taxon_name]").value, "");
});

async function openCard({ form = "", refuse = false, answer = ANSWER, tab = "info", addId = true, comment = "" } = {}) {
  const html = fs.readFileSync(path.join(__dirname, "data/inat-identify.html"), "utf8");
  const w = new JSDOM(html, { url: "https://www.inaturalist.org/observations/identify", runScripts: "outside-only" }).window;
  windows.push(w);
  const doc = w.document;
  const panel = doc.createElement("div");
  panel.innerHTML = FORM(form);
  // Identify's Add ID button and tabs; React draws the form a moment after the press.
  const extra = doc.createElement("div");
  extra.innerHTML = `<ul class="inat-tabs"><li><button class="t-info">Info</button></li><li><button>Suggestions</button></li></ul>
    <div class="inat-tab info-tab ${tab === "info" ? "active" : ""}"><form class="CommentForm"><textarea>${comment}</textarea></form>
    ${addId ? '<div class="tools"><button class="add-id"><i class="icon-identification"></i> Add ID</button></div>' : ""}</div>`;
  const infoTab = extra.querySelector(".info-tab");
  infoTab.append(panel);
  doc.querySelector(".ObservationModal").append(extra);
  let opened = 0;
  extra.querySelector(".t-info").addEventListener("click", () => infoTab.classList.add("active"));
  if (addId) extra.querySelector(".add-id").addEventListener("click", () => {
    opened++;
    setTimeout(() => { panel.querySelector("form").classList.remove("collapse"); extra.querySelector(".CommentForm").classList.add("collapse"); }, 80);
  });
  const copied = [];
  Object.defineProperty(w.navigator, "clipboard", { value: { writeText: async (t) => { if (refuse) throw new Error("refused"); copied.push(t); } } });
  w.browser = {
    storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    runtime: {
      sendMessage: async (m) => {
        if (m.type === "inatObservation") return { ok: true, info: Inat.observationInfo(Object.assign({}, OBS, { id: Number(m.id) })) };
        if (m.type === "vision") return { ok: true, data: answer };
        return undefined;
      },
      connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
    },
  };
  w.console.info = () => {};
  captureCards(w);
  for (const f of SCRIPTS) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));
  await sleep(2000);
  doc.querySelector("fbv-bar").shadowRoot.querySelector("button").click();
  await sleep(100);
  return { w, doc, copied, root: cardRoot(doc.querySelector("fbv-card")), box: panel.querySelector("[name=taxon_name]"), extra, opened: () => opened };
}

test("every Vision name has the icon on its left; pressing one copies exactly that name and fills the open form", async () => {
  const { root, copied, box } = await openCard();
  const cells = [...root.querySelectorAll("td.n")];
  assert.ok(cells.length > 3);
  for (const td of cells) assert.ok(td.firstChild.matches("button.cp"));
  assert.ok(root.querySelector(".answer").firstChild.matches("button.cp"));
  const name = ANSWER.ranks.species[0].name;
  const b = cells[0].firstChild;
  assert.equal(b.getAttribute("aria-label"), `Copy ${name}`);
  b.click();
  await sleep(20);
  assert.deepEqual(copied, [name]);
  assert.equal(box.value, name);
  assert.equal(b.textContent, "✓");
  await sleep(1300);
  assert.ok(b.querySelector("svg"), "the icon comes back");
});

test("ID form closed: it's opened, then filled", async () => {
  const { root, copied, box, opened } = await openCard({ form: "collapse" });
  root.querySelector("td.n button.cp").click();
  await sleep(300);
  assert.equal(copied.length, 1);
  assert.equal(opened(), 1);
  assert.equal(box.value, ANSWER.ranks.species[0].name);
});

test("writing a comment: the name is only copied, and the focus stays in the comment", async () => {
  for (const comment of ["", "Looks like "]) {
    const { doc, root, copied, box, extra, opened } = await openCard({ form: "collapse", comment });
    const text = extra.querySelector(".CommentForm textarea");
    text.focus();
    root.querySelector("td.n button.cp").click();
    await sleep(300);
    assert.equal(copied.length, 1);
    assert.equal(opened(), 0);
    assert.equal(box.value, "");
    assert.equal(doc.activeElement, text);
    assert.equal(text.value, comment);
  }
});

test("a half-written comment without the focus: still only copied", async () => {
  const { root, copied, opened } = await openCard({ form: "collapse", comment: "half a comment" });
  root.querySelector("td.n button.cp").click();
  await sleep(300);
  assert.equal(copied.length, 1);
  assert.equal(opened(), 0);
});

test("writing the ID's remark: the species box is left alone, until you click in it", async () => {
  const { root, box } = await openCard();
  const remark = box.form.querySelector("textarea");
  remark.focus();
  remark.value = "Compare with ";
  root.querySelector("td.n button.cp").click();
  await sleep(20);
  assert.equal(box.value, "");
  box.focus();
  root.querySelector("td.n button.cp").click();
  await sleep(20);
  assert.equal(box.value, ANSWER.ranks.species[0].name);
  assert.equal(remark.value, "Compare with ");
});

test("ID form already open: Add ID isn't pressed again", async () => {
  const { root, opened } = await openCard();
  root.querySelector("td.n button.cp").click();
  await sleep(200);
  assert.equal(opened(), 0);
});

test("another tab showing: the Info tab comes up with the form filled", async () => {
  const { root, box, extra } = await openCard({ form: "collapse", tab: "suggestions" });
  root.querySelector("td.n button.cp").click();
  await sleep(300);
  assert.ok(extra.querySelector(".info-tab").classList.contains("active"));
  assert.equal(box.value, ANSWER.ranks.species[0].name);
});

test("no Add ID button (signed out, or iNaturalist changed): only copied", async () => {
  const { root, copied, box } = await openCard({ form: "collapse", addId: false });
  root.querySelector("td.n button.cp").click();
  await sleep(200);
  assert.equal(copied.length, 1);
  assert.equal(box.value, "");
});

test("two names pressed while the form opens: the last one goes in", async () => {
  const { root, box } = await openCard({ form: "collapse" });
  const b = root.querySelectorAll("td.n button.cp");
  b[0].click();
  await sleep(20);
  b[1].click();
  await sleep(400);
  assert.equal(box.value, ANSWER.ranks.species[1].name);
});

test("moving on while the form opens writes nothing", async () => {
  const { doc, root, box } = await openCard({ form: "collapse" });
  root.querySelector("td.n button.cp").click();
  for (const a of doc.querySelectorAll('.ObservationModal a[href^="/observations/"]')) a.setAttribute("href", "/observations/7654321");
  await sleep(300);
  assert.equal(box.value, "");
});

test("a clipboard that refuses shows it, and the form is still filled", async () => {
  const { root, box } = await openCard({ refuse: true });
  const b = root.querySelector("td.n button.cp");
  b.click();
  await sleep(20);
  assert.equal(b.textContent, "!");
  assert.equal(box.value, ANSWER.ranks.species[0].name);
});

test("moved to another observation since: the name doesn't go in its form", async () => {
  const { doc, root, copied, box } = await openCard();
  const b = root.querySelector("td.n button.cp");
  for (const a of doc.querySelectorAll('.ObservationModal a[href^="/observations/"]')) a.setAttribute("href", "/observations/7654321");
  b.click();
  await sleep(20);
  assert.equal(copied.length, 1);
  assert.equal(box.value, "");
});

test("a name opens its iNaturalist page in a new tab; one its address can't carry is looked up, with the search as its link", async () => {
  const row = (name) => ({ name, confidence: 0.4 });
  const answer = Object.assign({}, ANSWER, { ranks: { species: [row("Tricholoma argyraceum"), row("Tricholoma sp. 'moseri-CA01'"), row("Tricholoma stanford-gray")], genus: [row("Tricholoma")] } });
  const { root, w } = await openCard({ answer });
  const links = [...root.querySelectorAll("td.n a")];
  assert.deepEqual(links.map((a) => a.href), [
    "https://www.inaturalist.org/taxa/Tricholoma_argyraceum",
    "https://www.inaturalist.org/taxa/search?q=Tricholoma%20sp.%20%27moseri-CA01%27",
    "https://www.inaturalist.org/taxa/Tricholoma_stanford-gray",
    "https://www.inaturalist.org/taxa/Tricholoma",
  ]);
  assert.ok(links.every((a) => a.target === "_blank" && a.rel === "noopener noreferrer"));
  assert.ok(root.querySelector(".answer a.tx"));
  const down = new w.MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true });
  links[0].dispatchEvent(down);
  assert.ok(down.defaultPrevented, "focus stays with Identify");

  // A click on the second is looked up first; the others are plain links.
  const sent = [];
  w.browser.runtime.sendMessage = async (m) => { sent.push(JSON.parse(JSON.stringify(m))); return { ok: true }; };
  const click = (a, type, opts) => {
    const e = new w.MouseEvent(type, Object.assign({ bubbles: true, cancelable: true }, opts));
    a.dispatchEvent(e);
    return e.defaultPrevented;
  };
  assert.equal(click(links[1], "click"), true);
  assert.equal(click(links[1], "auxclick", { button: 1 }), true);
  assert.equal(click(links[1], "click", { ctrlKey: true }), true);
  assert.equal(click(links[1], "auxclick", { button: 2 }), false, "the right-click menu is left alone");
  assert.equal(click(links[1], "click", { shiftKey: true }), false);
  assert.equal(click(links[0], "click"), false);
  const name = "Tricholoma sp. 'moseri-CA01'";
  assert.deepEqual(sent, [false, true, true].map((behind) => ({ type: "openTaxon", name, behind })));
});

test("ranks below species are left out of the ID form, as iNaturalist writes names", async () => {
  for (const [name, plain] of [
    ["Amanita muscaria subsp. flavivolvata", "Amanita muscaria flavivolvata"],
    ["Amanita muscaria ssp. flavivolvata", "Amanita muscaria flavivolvata"],
    ["Amanita muscaria var. alba", "Amanita muscaria alba"],
    ["Amanita muscaria f. alba", "Amanita muscaria alba"],
    ["Amanita muscaria subsp. flavivolvata var. alba", "Amanita muscaria alba"],
    ["Mentha × piperita var. citrata", "Mentha × piperita citrata"],
    ["Mentha ×piperita var. citrata", "Mentha ×piperita citrata"],
    ["Mentha x piperita var. citrata", "Mentha x piperita citrata"],
    ["Amanita muscaria", "Amanita muscaria"],
    ["Amanita", "Amanita"],
    ["Tricholoma sp. 'moseri-CA01'", "Tricholoma sp. 'moseri-CA01'"],
  ]) assert.equal(Inat.plainName(name), plain);
  const name = "Amanita muscaria subsp. flavivolvata";
  const answer = Object.assign({}, ANSWER, { ranks: { species: [{ name, confidence: 0.9 }] } });
  const { root, box, copied } = await openCard({ answer });
  root.querySelector("td.n button.cp").click();
  await sleep(20);
  assert.equal(box.value, "Amanita muscaria flavivolvata");
  assert.deepEqual(copied, [name]);
});

const key = (w, k, target, more) => {
  const e = new w.KeyboardEvent("keydown", Object.assign({ key: k, bubbles: true, cancelable: true, composed: true }, more));
  (target || w.document.body).dispatchEvent(e);
  return e;
};

test("v with Vision's answer on the card: its top species goes in the ID form", async () => {
  const { w, doc, box, copied, opened, extra } = await openCard({ form: "collapse", comment: "half a comment" });
  key(w, "v");
  await sleep(300);
  assert.equal(opened(), 1);
  assert.equal(box.value, ANSWER.ranks.species[0].name);
  assert.deepEqual(copied, [], "the clipboard is left alone");
  assert.equal(extra.querySelector(".CommentForm textarea").value, "half a comment");
  assert.equal(doc.activeElement, box);
  assert.ok(key(w, "v", box, { repeat: true }).defaultPrevented, "still held: not typed in the box");
  box.dispatchEvent(new w.KeyboardEvent("keyup", { key: "v", bubbles: true }));
  assert.ok(!key(w, "v", box).defaultPrevented, "pressed anew: typed as usual");
});

test("v with the card closed brings the card back first", async () => {
  const { w, doc, root, box } = await openCard();
  root.querySelector("button.x").click();
  key(w, "v");
  await sleep(50);
  assert.ok(doc.querySelector("fbv-card"));
  assert.equal(box.value, "");
  key(w, "v");
  await sleep(50);
  assert.equal(box.value, ANSWER.ranks.species[0].name);
});

test("v with no species in the answer fills nothing", async () => {
  const { w, box } = await openCard({ answer: Object.assign({}, ANSWER, { ranks: { genus: ANSWER.ranks.genus } }) });
  key(w, "v");
  await sleep(50);
  assert.equal(box.value, "");
});

// iNaturalist's list: title and subtitle, as its autocomplete writes them.
function list(doc, rows) {
  const ul = doc.createElement("ul");
  ul.className = "ac-menu";
  ul.innerHTML = rows.map(([title, subtitle], i) => `<li class="ac-result"><div class="ac" data-taxon-id="${i + 1}"><div class="ac-label"><span class="title">${title}</span><span class="subtitle">${subtitle || ""}</span></div></div></li>`).join("") +
    '<li class="ac-result"><div class="ac ac-message" data-type="search_external"><div class="ac-label"><span class="title">Search external</span></div></div></li>';
  const picked = [];
  ul.addEventListener("click", (e) => picked.push(e.target.closest(".ac").dataset.taxonId));
  doc.body.append(ul);
  return { ul, picked };
}

test("which entry of iNaturalist's list is the name", () => {
  const which = (name, rows, before) => {
    const w = new JSDOM("<body></body>").window;
    windows.push(w);
    const { ul } = list(w.document, rows);
    if (before) before(ul);
    const c = Inat.taxonChoice(w.document, name);
    return c ? c.closest(".ac").dataset.taxonId : null;
  };
  const am = "Amanita muscaria";
  assert.equal(which(am, [["Fly Agaric", `<i>${am}</i>`], ["American Fly Agaric", `<i>${am} flavivolvata</i>`]]), "1");
  assert.equal(which(`${am} subsp. flavivolvata`, [["Fly Agaric", `<i>${am}</i>`], ["American Fly Agaric", `<i>${am} flavivolvata</i>`]]), "2");
  assert.equal(which(am, [[`Complex ${am}`], [`<i>${am}</i>`, "Fly Agaric"]]), "2", "scientific names first; the complex isn't the species");
  assert.equal(which(am, [[am, "Complex"], [am, "Species"]]), "2");
  assert.equal(which("Russula", [["Brittlegills", "Genus Russula"], ["Russula", "Subgenus"], ["Section Russula"]]), "1");
  assert.equal(which("Russula", [["Russula", "Genus"]]), "1");
  assert.equal(which(am, [["Something else (Amanita muscaria)", "<i>Amanita alia</i>"]]), null, "a synonym is for you to pick");
  assert.equal(which(am, [[`<i>${am}</i>`, "Species"], [`<i>${am}</i>`, "Species"]]), null, "two taxa with the name");
  assert.equal(which(am, [[`<i>${am}</i>`]], (ul) => (ul.style.display = "none")), null, "hidden list");
  assert.equal(which(am, [[`<i>${am}</i>`], ["x"]], (ul) => ul.children[1].classList.add("active")), null, "you're choosing");
});

test("the name is picked from iNaturalist's list once it's up, unless you've typed since", async () => {
  const name = ANSWER.ranks.species[0].name;
  for (const typed of [false, true]) {
    const { doc, root, box } = await openCard();
    root.querySelector("td.n button.cp").click();
    await sleep(100);
    const { picked } = list(doc, [["Other", "<i>Other thing</i>"], [`<i>${name}</i>`, "Species"]]);
    if (typed) box.value += " x";
    assert.deepEqual(picked, [], "not before iNaturalist's typing delay is over");
    await sleep(500);
    assert.deepEqual(picked, typed ? [] : ["2"]);
  }
});

test("ticked names give the taxon that holds them, which goes in the ID form by its id", async () => {
  const { w, doc, root, copied, box } = await openCard();
  const base = w.browser.runtime.sendMessage;
  const asked = [];
  let hold = null;
  w.browser.runtime.sendMessage = async (m) => {
    if (m.type === "suggestTaxa") return { ok: true, results: [{ name: "Mycena", rank: "section", common: "", ids: [1, 5, 3] }, { name: "Mycena", rank: "genus", common: "Bonnets", ids: [1, 5] }] };
    if (m.type !== "fitTaxon") return base(m);
    asked.push(JSON.parse(JSON.stringify(m.names)));
    if (hold) await hold;
    return { ok: true, taxon: { id: 3, name: "Mycena", rank: "section", level: 13, label: `Mycena (section Mycena)` }, missing: [], asGenus: [{ name: "Mycena sp. 'XX99'", genus: "Mycena" }] };
  };
  const rows = [...root.querySelectorAll("td.n")];
  const boxes = rows.map((td) => td.nextSibling.querySelector("input[type=checkbox]"));
  assert.ok(boxes.every(Boolean), "right of every name");
  const fit = () => root.querySelector(".fit").textContent;
  assert.match(fit(), /Not sure\?/);
  boxes[0].click();
  boxes[1].click();
  await sleep(20);
  const [a, b] = ANSWER.ranks.species.map((r) => r.name);
  assert.deepEqual(asked.at(-1), [{ name: a, rank: "species" }, { name: b, rank: "species" }]);
  assert.match(fit(), /Includes both:Mycena \(section Mycena\)/);
  assert.match(fit(), /doesn't have Mycena sp\. 'XX99', so it counts as Mycena/);
  assert.equal(root.querySelector(".fit a.tx").href, "https://www.inaturalist.org/taxa/3");

  // Add one: typed, then Enter before the matches are in.
  [...root.querySelectorAll(".fit button")].find((x) => /Add a name/.test(x.textContent)).click();
  const input = root.querySelector(".fit input[type=text]");
  input.value = "Mycena";
  input.dispatchEvent(new w.Event("input"));
  input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
  await sleep(400);
  assert.deepEqual(asked.at(-1)[2], { name: "Mycena", rank: "section", ids: [1, 5, 3] });
  assert.match(fit(), /AlsoMycenasection/);
  assert.match(fit(), /Includes all 3/);
  assert.equal(root.querySelector(".fit td.n a.tx").href, "https://www.inaturalist.org/taxa/3", "the section, not the genus of that name");
  assert.equal(root.querySelector(".fit input[type=text]"), null, "closed again");
  const added = root.querySelector(".fit input[type=checkbox]");
  assert.ok(added.checked);
  added.click();
  await sleep(20);
  assert.equal(asked.at(-1).length, 2);
  assert.match(fit(), /AlsoMycenasection/, "one you added stays listed");

  // Its icon: the label is copied, the plain name typed, and the taxon itself picked.
  const { picked } = list(doc, [["Mycena", "Genus"], ["x", ""], ["Mycena", "Section"]]);
  root.querySelector(".fit .answer .cp").click();
  await sleep(700);
  assert.deepEqual(copied, ["Mycena (section Mycena)"]);
  assert.equal(box.value, "Mycena");
  assert.deepEqual(picked, ["3"]);
  root.querySelector(".fit td.n .cp").click();
  await sleep(700);
  assert.deepEqual(picked, ["3", "3"], "the one you added, by its id too");

  // A slow answer to boxes since changed isn't shown.
  let go;
  hold = new Promise((r) => (go = r));
  boxes[2].click();
  for (const x of [boxes[0], boxes[1], boxes[2]]) x.click();
  go();
  await sleep(20);
  assert.match(fit(), /Not sure\?/);
  assert.ok(boxes.every((x) => !x.checked));
});

test("the card redrawn while you type a name to add: the text and the cursor stay", async () => {
  const { w, doc, root } = await openCard();
  [...root.querySelectorAll(".fit button")].find((x) => /Add a name/.test(x.textContent)).click();
  const input = root.querySelector(".fit input[type=text]");
  input.value = "Myc";
  assert.equal(root.activeElement, input);
  root.querySelector("h3 button").click(); // Run again
  await sleep(100);
  assert.equal(root.querySelector(".fit input[type=text]"), input);
  assert.equal(input.value, "Myc");
  assert.equal(root.activeElement, input);
  input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  assert.equal(root.querySelector(".fit input[type=text]"), null);
  assert.equal(root.activeElement, null, "Identify's keys work again");
});

test("names added: two of the same name and rank both count; one Vision listed is just ticked; no rows, still there", async () => {
  const { w, root } = await openCard();
  const base = w.browser.runtime.sendMessage;
  const top = ANSWER.ranks.species[0].name;
  let results, names, empty = false;
  w.browser.runtime.sendMessage = async (m) => {
    if (m.type === "suggestTaxa") return { ok: true, results };
    if (m.type === "vision" && empty) return { ok: true, data: Object.assign({}, ANSWER, { answer: null, ranks: {} }) };
    if (m.type !== "fitTaxon") return base(m);
    names = JSON.parse(JSON.stringify(m.names));
    return { ok: true, taxon: { id: 1, name: "Life", rank: "stateofmatter", level: 100, label: "Life" }, missing: [], asGenus: [] };
  };
  const add = async (n) => {
    [...root.querySelectorAll(".fit button")].find((x) => /Add a name/.test(x.textContent)).click();
    const input = root.querySelector(".fit input[type=text]");
    input.value = "abc";
    input.dispatchEvent(new w.Event("input"));
    await sleep(350);
    root.querySelectorAll(".fit .picks button")[n].click();
    await sleep(20);
  };
  results = [{ name: "Twin", rank: "genus", common: "", ids: [1, 5] }, { name: "Twin", rank: "genus", common: "", ids: [1, 6] }, { name: top, rank: "species", common: "", ids: [1, 5, 7] }];
  await add(0);
  await add(1);
  assert.deepEqual(names.map((n) => n.ids), [[1, 5], [1, 6]]);
  root.querySelector(".fit input[type=checkbox]").click();
  await sleep(20);
  assert.deepEqual(names.map((n) => n.ids), [[1, 6]], "each has its own box");
  await add(2);
  assert.equal(names.length, 2);
  assert.deepEqual(names[1].ids, [1, 5, 7], "still the very taxon you picked");
  assert.ok(root.querySelector("td.c input").checked, "Vision's own row");
  assert.equal(root.querySelectorAll(".fit td.n").length, 2);
  empty = true;
  root.querySelector("h3 button").click(); // Run again
  await sleep(100);
  assert.equal(root.querySelectorAll(".fit td.n").length, 3, "Vision's, now gone from its answer, is listed too");
  assert.match(root.querySelector(".fit").textContent, /Includes both:Life/);
  assert.match(root.querySelector(".fit").textContent, /Add a name/);
});
