// The DNA button and the card's barcode section on iNaturalist.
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
const BASES = "ACGTTGCA".repeat(20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withFields = (...ofvs) => Object.assign({}, OBS, { ofvs });
const ITS = { name: "DNA Barcode ITS", value: BASES };

const NAMED = { status: "named", name: "Russula sp. 'IN114'", kind: "provisional", votes: 9, total: 10, identity: 99.86, floor: 99.5,
  others: [{ name: "Russula b", kind: "species", votes: 1, identity: 99.6, examples: [{ specimen: "inat:77", mm: "MM770" }] }], own: ["Russula sp. 'IN114'"], examples: [{ specimen: "inat:55", mm: "MM550" }, { specimen: "mo:66", mm: "MM660" }, { specimen: "", mm: "MM880" }],
  length: 160, version: "2026-12-23" };

test("barcodes come from the ITS fields only, as bare bases", () => {
  const info = Inat.observationInfo(withFields(
    { name: "DNA Barcode ITS", value: ">read 1\n" + BASES.toLowerCase().replace(/(.{60})/g, "$1\n") },
    { name: "DNA Barcode ITS #2", value: "Use this no." },
    { name: "Sequence Variant A (DNA Barcode ITS)", value: BASES + "GGG" },
    { name: "DNA Barcode LSU", value: BASES + "TTT" },
    { name: "MycoMap BLAST Results", value: "https://mycomap.com/genetics/blast-search/x-r1/" }));
  assert.deepEqual(info.barcodes.map((b) => b.bases), [BASES, BASES + "GGG"]);
  assert.equal(info.blastPage, "https://mycomap.com/genetics/blast-search/x-r1/");
  assert.equal(Inat.observationInfo(withFields({ name: "MycoMap BLAST Results", value: "javascript:alert(1)" })).blastPage, null);
  assert.deepEqual(Inat.observationInfo(OBS).barcodes, [], "too short to be a barcode");
});

const windows = [];
test.after(() => { for (const w of windows) w.close(); });

async function open(obs, answer) {
  const html = fs.readFileSync(path.join(__dirname, "data/inat-identify.html"), "utf8");
  const w = new JSDOM(html, { url: "https://www.inaturalist.org/observations/identify", runScripts: "outside-only" }).window;
  windows.push(w);
  const sent = [];
  w.browser = {
    storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    runtime: {
      sendMessage: async (m) => {
        sent.push(m);
        if (m.type === "inatObservation") return { ok: true, info: Inat.observationInfo(Object.assign({}, obs, { id: Number(m.id) })) };
        if (m.type === "vision") return { ok: false, error: "fake vision" };
        if (m.type === "localUp") return { up: false };
        return answer ? answer(m) : undefined;
      },
    },
  };
  w.console.info = () => {};
  captureCards(w);
  for (const f of SCRIPTS) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));
  await sleep(2000);
  const bar = w.document.querySelector("fbv-bar").shadowRoot;
  const press = async (name) => {
    [...bar.querySelectorAll("button")].find((b) => b.textContent.startsWith(name)).click();
    await sleep(80);
    return cardRoot(w.document.querySelector("fbv-card"));
  };
  return { bar, sent, press };
}

test("no barcode: no DNA button and nothing looked up", async () => {
  const { bar, sent, press } = await open(OBS);
  assert.deepEqual([...bar.querySelectorAll("button")].map((b) => b.textContent), ["Vision", "Codex"]);
  const root = await press("Vision");
  assert.doesNotMatch(root.textContent.replace(/<style>.*<\/style>/s, ""), /DNA barcode \(ITS\)/);
  assert.ok(!sent.some((m) => m.type === "barcode"));
});

test("DNA: shows the name, the votes, other names and MycoMap's own record; Vision isn't run", async () => {
  const { bar, sent, press } = await open(withFields(ITS), () => ({ ok: true, data: NAMED }));
  const root = await press("DNA");
  const text = root.textContent;
  // Every name links to its specimens and to the sequence that matched.
  assert.match(text, /Examples: 55 \(sequence\), MO 66 \(sequence\), MM880/);
  assert.match(text, /best 99\.6%From: 77 \(sequence\)/);
  const hrefs = [...root.querySelectorAll("a")].map((a) => a.href);
  for (const url of ["https://www.inaturalist.org/observations/55", "https://mushroomobserver.org/66", "https://mycomap.org/sequences/880",
    "https://www.inaturalist.org/observations/77", "https://mycomap.org/sequences/770"]) assert.ok(hrefs.includes(url), url);
  assert.match(text, /Russula sp\. 'IN114' · provisional name/);
  assert.match(text, /9 of 10 specimens matching at 99\.5% or more, best 99\.9%/);
  assert.match(text, /Russula b · 1 specimen, best 99\.6%/);
  assert.match(text, /has this observation validated as Russula sp\. 'IN114'/);
  assert.doesNotMatch(text, /Weaker match/);
  assert.deepEqual(sent.filter((m) => m.type === "barcode").map((m) => ({ ...m })), [{ type: "barcode", sequence: BASES, observation: "inat:1234567" }]);
  assert.ok(!sent.some((m) => m.type === "vision"));
  assert.equal(bar.querySelectorAll("button")[2].textContent, "DNA ✓");
});

test("a few specimens under another genus are a footnote; close relatives and real rivals stay listed", async () => {
  const other = (name, votes) => ({ name, kind: "species", votes, identity: 100, examples: [{ specimen: "inat:77", mm: "MM770" }] });
  const { press } = await open(withFields(ITS), () => ({ ok: true, data: Object.assign({}, NAMED, { votes: 24, total: 36,
    others: [other("Lactarius x", 10), other("Russula b", 1), other("Beauveria bassiana", 1)] }) }));
  const root = await press("DNA");
  assert.deepEqual([...root.querySelectorAll(".stray")].map((e) => e.textContent),
    ["Probably mislabelled or contaminated: 1 specimen filed as Beauveria bassiana · 77 (sequence)"]);
  const listed = [...root.querySelectorAll("li")].map((e) => e.textContent).join("|");
  assert.match(listed, /Lactarius x.*Russula b/);
  assert.doesNotMatch(listed, /Beauveria/);
});

test("opening the card with Vision looks the barcode up too; a 99% match says it's weaker; nothing close says so", async () => {
  const answers = [Object.assign({}, NAMED, { floor: 99, own: [] }), Object.assign({}, NAMED, { status: "none", own: [],
    others: [{ name: "Russula c", kind: "species", votes: 2, identity: 97.21, examples: [{ specimen: "gb:X1", mm: "MM990" }] }] })];
  const { press } = await open(withFields(ITS, { name: "DNA Barcode ITS #2", value: BASES + "GGG" }), () => ({ ok: true, data: answers.shift() }));
  const text = (await press("Vision")).textContent;
  assert.match(text, /Weaker match/);
  assert.match(text, /DNA Barcode ITS #2 \(160 bp\)Nothing in MycoMap at 99% or more/);
  assert.match(text, /Russula c · 97\.2%/);
});

test("a barcode changed on iNaturalist is looked up again when Vision re-reads the observation; an unchanged one isn't", async () => {
  const obs = withFields(ITS);
  const { sent, press } = await open(obs, (m) => ({ ok: true, data: Object.assign({}, NAMED, { name: m.sequence === BASES ? "Russula old" : "Russula new" }) }));
  const looked = () => sent.filter((m) => m.type === "barcode").map((m) => m.sequence);
  const root = await press("DNA");
  const runVision = async () => {
    [...root.querySelectorAll("button")].find((b) => /^Run/.test(b.textContent)).click();
    await sleep(80);
  };
  await runVision();
  assert.deepEqual(looked(), [BASES]);
  obs.ofvs = [{ name: "DNA Barcode ITS", value: BASES + "GGG" }];
  await runVision();
  assert.deepEqual(looked(), [BASES, BASES + "GGG"]);
  assert.match(root.textContent, /Russula new/);
  assert.doesNotMatch(root.textContent, /Russula old/);
});

test("not set up: the Download button fetches the database, then looks up", async () => {
  let ready = false;
  const { sent, press } = await open(withFields(ITS), (m) => {
    if (m.type === "barcodeUpdate") { ready = true; return { ok: true, data: {} }; }
    return ready ? { ok: true, data: NAMED } : { ok: false, error: "not here yet", setup: true };
  });
  const root = await press("DNA");
  assert.match(root.textContent, /not here yet/);
  [...root.querySelectorAll("button")].find((b) => b.textContent === "Download").click();
  await sleep(80);
  assert.match(root.textContent, /provisional name/);
  assert.deepEqual(sent.map((m) => m.type).filter((x) => /barcode/.test(x)), ["barcode", "barcodeUpdate", "barcode"]);
});
