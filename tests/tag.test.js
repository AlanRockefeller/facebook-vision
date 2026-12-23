// The card's T on iNaturalist: @mention everyone who commented on or identified the
// observation, except you and anyone whose standing ID is already your name or finer.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RUSSULA = { id: 100, ancestor_ids: [1, 47170, 100] };
const CREMO = { id: 200, name: "Russula cremoricolor", ancestor_ids: [1, 47170, 100, 200] };
const CREMO_VAR = { id: 300, ancestor_ids: [1, 47170, 100, 200, 300] };
const OTHER = { id: 400, ancestor_ids: [1, 47170, 100, 400] };
const user = (id, login) => ({ id, login });
const ident = (u, taxon, at, extra) => Object.assign({ user: u, taxon: Object.assign({ name: "Russula sp." }, taxon), created_at: at, current: true }, extra);

const ME = user(9, "alan");
function observation() {
  return Object.assign({}, OBS, {
    identifications: [
      ident(user(1, "sample_observer"), RUSSULA, "2026-11-28T10:00:00Z", { own_observation: true }),
      ident(user(4, "coarse"), RUSSULA, "2026-11-28T11:00:00Z"),
      ident(user(5, "changed"), CREMO, "2026-11-28T12:00:00Z", { current: false }),
      ident(ME, CREMO, "2026-11-29T09:00:00Z"),
      ident(user(2, "agrees"), CREMO, "2026-11-29T10:00:00Z"),
      ident(user(3, "finer"), CREMO_VAR, "2026-11-29T11:00:00Z"),
      ident(user(5, "changed"), OTHER, "2026-11-29T12:00:00Z"),
      ident(user(6, "hidden_one"), OTHER, "2026-11-29T13:00:00Z", { hidden: true }),
    ],
    comments: [
      { user: user(7, "commenter"), body: "Spore print?", created_at: "2026-11-28T11:30:00Z" },
      { user: user(2, "agrees"), body: "Peppery", created_at: "2026-11-28T09:00:00Z" },
      { user: ME, body: "Thanks", created_at: "2026-11-29T09:30:00Z" },
      { user: user(8, "spammer"), body: "buy", created_at: "2026-11-29T09:40:00Z", spam: true },
    ],
  });
}

test("who gets tagged against your latest ID: commenters and other names, not you, agreeing or finer IDs", () => {
  const a = Inat.observationInfo(observation()).activity;
  const target = Inat.lastTaxonOf(a, ME);
  assert.deepEqual(target, { id: 200, name: "Russula cremoricolor" });
  assert.deepEqual(Inat.mentionTargets(a, ME, target.id), ["sample_observer", "coarse", "commenter", "changed"]);
});

test("against a different name being proposed, those who agreed with your old one are tagged", () => {
  const a = Inat.observationInfo(observation()).activity;
  assert.deepEqual(Inat.mentionTargets(a, ME, 400), ["agrees", "sample_observer", "coarse", "commenter", "finer"]);
});

test("your latest standing ID counts, not a withdrawn later one; you are matched by login too", () => {
  const o = observation();
  o.identifications.push(ident(ME, OTHER, "2026-11-30T09:00:00Z", { current: false }));
  const a = Inat.observationInfo(o).activity;
  assert.equal(Inat.lastTaxonOf(a, ME).id, 200);
  assert.equal(Inat.lastTaxonOf(a, { id: 12345, login: "ALAN" }).id, 200);
  assert.equal(Inat.lastTaxonOf(a, { id: 77, login: "nobody" }), null);
  // Only withdrawn IDs: no name of yours.
  const w = observation();
  w.identifications = w.identifications.map((i) => (i.user.id === 9 ? Object.assign({}, i, { current: false }) : i));
  assert.equal(Inat.lastTaxonOf(Inat.observationInfo(w).activity, ME), null);
});

test("activity is ordered by time, whatever UTC offset the API wrote", () => {
  const o = observation();
  o.identifications = [];
  o.comments = [
    { user: user(11, "later"), body: "a", created_at: "2024-11-03T01:10:00-08:00" }, // 09:10Z
    { user: user(12, "earlier"), body: "b", created_at: "2024-11-03T01:50:00-07:00" }, // 08:50Z
  ];
  assert.deepEqual(Inat.mentionTargets(Inat.observationInfo(o).activity, ME, 200), ["earlier", "later"]);
});

function page(html) {
  return new JSDOM(`<body>${html}</body>`, { url: "https://www.inaturalist.org/observations/identify" }).window;
}

test("page: signed-in user, the taxon chosen in the visible ID form, the open text box", () => {
  const w = page(`<script>var CURRENT_USER; CURRENT_USER = { id: 9, login: 'alan-r_2', email: "" };</script>
    <form class="IdentificationForm collapse"><input name="taxon_name" value="Russula"><input type="hidden" name="taxon_id" value="100"><textarea id="idbox"></textarea></form>
    <form class="CommentForm"><textarea id="cbox"></textarea></form>`);
  const d = w.document;
  assert.deepEqual(Inat.currentUser(d), { id: 9, login: "alan-r_2" });
  assert.equal(Inat.proposedTaxon(d), null, "a collapsed ID form isn't being used");
  assert.equal(Inat.commentBox(d).id, "cbox");
  const f = d.querySelector(".IdentificationForm");
  f.classList.remove("collapse");
  d.querySelector(".CommentForm").classList.add("collapse");
  assert.deepEqual(Inat.proposedTaxon(d), { id: 100, name: "Russula" });
  assert.equal(Inat.commentBox(d).id, "idbox");
  f.querySelector("[name=taxon_name]").value = "";
  assert.equal(Inat.proposedTaxon(d), null, "name cleared: nothing chosen");
  assert.equal(Inat.currentUser(page("<script>var CURRENT_USER;</script>").document), null);
});

test("page: the observation page's ID tab and comment tab", () => {
  const w = page(`<div class="comment_id_panel"><div class="tab-content">
    <div class="tab-pane comment_tab"><textarea id="cbox"></textarea></div>
    <div class="tab-pane active id_tab"><input name="taxon_name" value="Russula cremoricolor"><input type="hidden" name="taxon_id" value="200"><textarea id="idbox"></textarea></div>
    </div></div>`);
  assert.equal(Inat.proposedTaxon(w.document).id, 200);
  assert.equal(Inat.commentBox(w.document).id, "idbox");
});

test("mentions go at the end of what's typed, once each, as typing would", () => {
  const w = page("<textarea></textarea>");
  const box = w.document.querySelector("textarea");
  let inputs = 0;
  box.addEventListener("input", () => inputs++);
  box.value = "Looks like R. cremoricolor to me, @Coarse";
  assert.equal(Inat.addMentions(box, ["coarse", "commenter", "changed"]), 2);
  assert.equal(box.value, "Looks like R. cremoricolor to me, @Coarse @commenter @changed ");
  assert.equal(inputs, 1);
  assert.equal(box.selectionStart, box.value.length);
  assert.equal(Inat.addMentions(box, ["commenter"]), 0);
  assert.equal(inputs, 1);
});

// ------------------------------------------------------------ the T on the card

const windows = [];
test.after(() => { for (const w of windows) w.close(); });

function setup({ signedIn = true, forms = "comment", onFresh, onComment } = {}) {
  const html = fs.readFileSync(path.join(__dirname, "data/inat-identify.html"), "utf8");
  const dom = new JSDOM(html, { url: "https://www.inaturalist.org/observations/identify", runScripts: "outside-only" });
  const w = dom.window;
  windows.push(w);
  const doc = w.document;
  if (signedIn) {
    const s = doc.createElement("script");
    s.textContent = "var CURRENT_USER; CURRENT_USER = { id: 9, login: 'alan', email: \"\" };";
    doc.head.append(s);
  }
  const panel = doc.createElement("div");
  panel.innerHTML = `<form class="IdentificationForm ${forms === "id" ? "" : "collapse"}"><input name="taxon_name"><input type="hidden" name="taxon_id"><textarea class="idbox"></textarea></form>
    <form class="CommentForm ${forms === "comment" ? "" : "collapse"}"><textarea class="cbox"></textarea></form>
    <button class="comment-btn" type="button">Comment</button>`;
  panel.querySelector(".comment-btn").addEventListener("click", () => {
    panel.querySelector(".IdentificationForm").classList.add("collapse");
    setTimeout(() => panel.querySelector(".CommentForm").classList.remove("collapse"), 50);
    if (onComment) onComment(doc);
  });
  doc.querySelector(".ObservationModal").append(panel);
  const sent = [];
  let freshCount = 0;
  w.browser = {
    storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    runtime: {
      sendMessage: async (m) => {
        sent.push(m);
        let o = null;
        if (m.type === "inatObservation" && m.fresh && onFresh) o = await onFresh(doc, ++freshCount);
        if (m.type === "inatObservation") return { ok: true, info: Inat.observationInfo(Object.assign(o || observation(), { id: Number(m.id) })) };
        if (m.type === "vision") return { ok: false, error: "fake vision" };
        return undefined;
      },
      connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
    },
  };
  w.console.info = () => {};
  captureCards(w);
  for (const f of SCRIPTS) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));
  return { w, doc, sent, panel };
}

async function openCard(doc) {
  await sleep(2000);
  doc.querySelector("fbv-bar").shadowRoot.querySelector("button").click();
  await sleep(50);
  return cardRoot(doc.querySelector("fbv-card"));
}

async function pressT(root) {
  root.querySelector("button.tag").click();
  await sleep(250);
  return root.querySelector(".tagnote").textContent;
}

test("T: tags against your latest ID into the open comment box, fetched fresh", async () => {
  const { doc, sent, panel } = setup();
  const root = await openCard(doc);
  const t = root.querySelector("button.tag");
  assert.equal(t.textContent, "T");
  assert.notEqual(t.style.display, "none");
  assert.equal(await pressT(root), "Tagged 4 who haven't said Russula cremoricolor.");
  assert.equal(panel.querySelector(".cbox").value, "@sample_observer @coarse @commenter @changed ");
  assert.ok(sent.some((m) => m.type === "inatObservation" && m.fresh === true));
  assert.equal(await pressT(root), "Already tagged for Russula cremoricolor.");
});

test("T: the name chosen in the ID form wins, and the mentions go in the ID's remark", async () => {
  const { doc, panel } = setup({ forms: "id" });
  panel.querySelector("[name=taxon_name]").value = "Russula other";
  panel.querySelector("[name=taxon_id]").value = "400";
  panel.querySelector(".idbox").value = "Spores are wrong for cremoricolor.";
  const root = await openCard(doc);
  assert.equal(await pressT(root), "Tagged 5 who haven't said Russula other.");
  assert.equal(panel.querySelector(".idbox").value, "Spores are wrong for cremoricolor. @agrees @sample_observer @coarse @commenter @finer ");
  assert.equal(panel.querySelector(".cbox").value, "");
});

test("T: with no box open, Identify's comment box is opened", async () => {
  const { doc, panel } = setup({ forms: "none" });
  const root = await openCard(doc);
  assert.equal(await pressT(root), "Tagged 4 who haven't said Russula cremoricolor.");
  assert.match(panel.querySelector(".cbox").value, /^@sample_observer /);
});

test("T: signed out, nothing is added", async () => {
  const { doc, panel } = setup({ signedIn: false });
  const root = await openCard(doc);
  assert.equal(await pressT(root), "Sign in to iNaturalist first.");
  assert.equal(panel.querySelector(".cbox").value, "");
});

const goTo = (doc, id) => { for (const a of doc.querySelectorAll('.ObservationModal a[href^="/observations/"]')) a.setAttribute("href", `/observations/${id}`); };

test("T: moving to the next observation while the comment box opens writes nothing", async () => {
  const { doc, panel } = setup({ forms: "none", onComment: (d) => goTo(d, "7654321") });
  const root = await openCard(doc);
  root.querySelector("button.tag").click();
  await sleep(400);
  assert.equal(root.querySelector(".tagnote").textContent, "This isn't the observation shown.");
  assert.equal(panel.querySelector(".cbox").value, "");
});

test("T: pressed twice, the later press's reading wins even if the earlier one finishes last", async () => {
  const { doc, panel } = setup({
    onFresh: async (d, n) => {
      if (n === 1) { await sleep(300); return null; } // the older reading: coarse still on Russula
      const o = observation(); // by now coarse agrees
      o.identifications.push(ident(user(4, "coarse"), CREMO, "2026-11-30T10:00:00Z"));
      o.identifications = o.identifications.map((i) => (i.user.id === 4 && i.taxon.id === 100 ? Object.assign({}, i, { current: false }) : i));
      return o;
    },
  });
  const root = await openCard(doc);
  root.querySelector("button.tag").click();
  await sleep(20);
  root.querySelector("button.tag").click();
  await sleep(600);
  assert.equal(panel.querySelector(".cbox").value, "@sample_observer @commenter @changed ");
  assert.equal(root.querySelector(".tagnote").textContent, "Tagged 3 who haven't said Russula cremoricolor.");
});

test("T: changing the chosen name while the observation loads writes nothing", async () => {
  const { doc, panel } = setup({
    forms: "id",
    onFresh: async (d) => { d.querySelector("[name=taxon_id]").value = "200"; d.querySelector("[name=taxon_name]").value = "Russula cremoricolor"; },
  });
  panel.querySelector("[name=taxon_name]").value = "Russula other";
  panel.querySelector("[name=taxon_id]").value = "400";
  const root = await openCard(doc);
  assert.equal(await pressT(root), "The chosen name changed. Press T again.");
  assert.equal(panel.querySelector(".idbox").value, "");
});

// iNaturalist's form for editing an ID or comment already posted.
function openEditor(doc, text = "") {
  const d = doc.createElement("div");
  d.className = "form-group edit-comment-id";
  d.innerHTML = '<div class="TextEditor"><textarea class="form-control"></textarea></div>';
  doc.querySelector(".ObservationModal .right-col").append(d);
  const box = d.querySelector("textarea");
  box.value = text;
  return box;
}

test("T: while you edit a posted ID or comment, the mentions go there, not in the comment box", async () => {
  const { doc, panel } = setup();
  const root = await openCard(doc);
  const cbox = panel.querySelector(".cbox");
  cbox.focus(); // used before the editor was opened
  const box = openEditor(doc, "Not Xylaria.");
  assert.equal(await pressT(root), "Tagged 4 who haven't said Russula cremoricolor.");
  assert.equal(box.value, "Not Xylaria. @sample_observer @coarse @commenter @changed ");
  assert.equal(cbox.value, "");
  // Editor closed: back to the comment box.
  box.closest(".edit-comment-id").remove();
  await pressT(root);
  assert.match(cbox.value, /^@sample_observer /);
});

test("T: with several boxes open, the one you were last in gets the mentions", async () => {
  const { doc, panel } = setup();
  const root = await openCard(doc);
  const a = openEditor(doc), b = openEditor(doc);
  a.focus();
  root.querySelector("button.tag").focus(); // as a real click does
  await pressT(root);
  assert.match(a.value, /^@sample_observer /);
  assert.equal(b.value, "");
  panel.querySelector(".cbox").focus();
  await pressT(root);
  assert.match(panel.querySelector(".cbox").value, /^@sample_observer /);
  assert.equal(b.value, "");
});

test("T: editing a posted ID ignores a name chosen in the form for a new one", async () => {
  const { doc, panel } = setup({ forms: "id" });
  panel.querySelector("[name=taxon_name]").value = "Russula other";
  panel.querySelector("[name=taxon_id]").value = "400";
  const root = await openCard(doc);
  const box = openEditor(doc);
  box.focus();
  assert.equal(await pressT(root), "Tagged 4 who haven't said Russula cremoricolor.");
  assert.match(box.value, /^@sample_observer /);
  panel.querySelector("[name=taxon_name]").focus(); // now in the ID form
  assert.equal(await pressT(root), "Tagged 5 who haven't said Russula other.");
  assert.match(panel.querySelector(".idbox").value, /^@agrees /);
});

test("T: an editor closed while the observation loads: nothing is written elsewhere", async () => {
  const { doc, panel } = setup({ onFresh: async (d) => { d.querySelector(".edit-comment-id").remove(); } });
  const root = await openCard(doc);
  openEditor(doc);
  assert.equal(await pressT(root), "The text box was closed. Press T again.");
  assert.equal(panel.querySelector(".cbox").value, "");
});

test("T: editing a comment with no standing ID of yours says so, unless the editor closed meanwhile", async () => {
  const noId = () => { const o = observation(); o.identifications = o.identifications.filter((i) => i.user.id !== 9); return o; };
  const { doc } = setup({ onFresh: async (d, n) => { if (n === 2) d.querySelector(".edit-comment-id").remove(); return noId(); } });
  const root = await openCard(doc);
  const box = openEditor(doc);
  assert.equal(await pressT(root), "You have no standing ID here to compare with. Add one first.");
  assert.equal(box.value, "");
  assert.equal(await pressT(root), "The text box was closed. Press T again.");
});
