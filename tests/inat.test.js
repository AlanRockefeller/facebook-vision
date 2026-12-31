const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const Inat = require("../extension/lib/inat.js");

const obs = () => JSON.parse(fs.readFileSync(path.join(__dirname, "data/inat-observation.json"), "utf8"));
const page = (url, html) => new JSDOM(html || fs.readFileSync(path.join(__dirname, "data/inat-identify.html"), "utf8"), { url }).window;

test("Identify modal: reads the observation id and the header anchor", () => {
  const w = page("https://www.inaturalist.org/observations/identify?place_id=14");
  const cur = Inat.currentObservation(w.document, w.location);
  assert.equal(cur.id, "1234567");
  assert.ok(cur.modal.classList.contains("ObservationModal"));
  assert.ok(cur.anchor.classList.contains("obs-modal-header"));
});

test("Identify with no modal open: nothing", () => {
  const w = page("https://www.inaturalist.org/observations/identify", "<body><div class='ObservationsGrid'></div></body>");
  assert.equal(Inat.currentObservation(w.document, w.location), null);
});

test("observation page: id from the URL, no anchor", () => {
  const w = page("https://www.inaturalist.org/observations/987", "<body></body>");
  assert.deepEqual(Inat.currentObservation(w.document, w.location), { id: "987", modal: null, anchor: null });
  const w2 = page("https://www.inaturalist.org/observations/987/edit", "<body></body>");
  assert.equal(Inat.currentObservation(w2.document, w2.location), null);
});

test("photo URLs: square -> original, query kept", () => {
  assert.equal(Inat.photoUrl("https://static.inaturalist.org/photos/12/square.jpeg?170", "original"), "https://static.inaturalist.org/photos/12/original.jpeg?170");
  assert.equal(Inat.photoUrl("https://inaturalist-open-data.s3.amazonaws.com/photos/11/square.jpg", "large"), "https://inaturalist-open-data.s3.amazonaws.com/photos/11/large.jpg");
});

test("observation info: photos, place, date, IDs, fields", () => {
  const info = Inat.observationInfo(obs());
  assert.equal(info.postId, "inat:1234567");
  assert.equal(info.site, "inat");
  assert.equal(info.date, "2026-11-28");
  assert.equal(info.photos.length, 2, "hidden photo dropped");
  assert.match(info.photos[0], /\/original\.jpg$/);
  assert.match(info.thumbs[0], /\/square\.jpg$/);
  assert.match(info.visionPhotos[1], /static\.inaturalist\.org\/photos\/12\/large\.jpeg\?/);
  assert.deepEqual([info.place.lat, info.place.lng, info.place.source], [37.0412, -122.0631, "inat"]);
  assert.match(info.place.label, /^Henry Cowell/);
  assert.equal(info.codexExtra.source, "inaturalist");
  assert.deepEqual(info.codexExtra.current_identifications, [
    "sample_observer (observer): genus Russula",
    "reviewer2: Russula cremoricolor: Peppery taste per notes",
  ]);
  assert.deepEqual(info.codexExtra.observation_fields, ["Spore Print Color: white", "DNA Barcode ITS: ACGT"]);
  assert.deepEqual(info.comments, ["reviewer2: Spore print?"]);
  assert.match(info.heading, /Observation 1234567 · by sample_observer · genus Russula \(brittlegills\)/);
});

test("photos off the photo hosts (copyright placeholder) are skipped", () => {
  const o = obs();
  o.photos.push({ url: "https://www.inaturalist.org/assets/copyright-infringement-square.png" });
  assert.equal(Inat.observationInfo(o).photos.length, 2);
});

test("obscured place is marked; no location or date gives null", () => {
  const o = obs();
  o.obscured = true;
  assert.match(Inat.observationInfo(o).place.label, /obscured/);
  delete o.geojson;
  o.location = null;
  o.observed_on = null;
  const info = Inat.observationInfo(o);
  assert.equal(info.place, null);
  assert.equal(info.date, null);
  assert.equal(info.codexExtra.coordinates, "");
});

test("the finest taxon that holds them all, and how it's written", () => {
  const section = [1, 2, 20, 21, 30], species = [1, 2, 20, 22];
  assert.equal(Inat.commonTaxon([section, [1, 2, 20, 21, 31]]), 21, "a section");
  assert.equal(Inat.commonTaxon([section, species]), 20);
  assert.equal(Inat.commonTaxon([section, [1, 2, 20]]), 20, "one that holds the other");
  assert.equal(Inat.commonTaxon([section]), 30, "one alone is itself");
  assert.equal(Inat.commonTaxon([section, [9]]), null);
  assert.equal(Inat.commonTaxon([]), null);
  const ancestors = [{ rank: "family", name: "Mycenaceae" }, { rank: "genus", name: "Mycena" }];
  assert.equal(Inat.taxonLabel({ name: "Mycena", rank: "section", ancestors }), "Mycena (section Mycena)");
  assert.equal(Inat.taxonLabel({ name: "Mycena", rank: "genus", ancestors }), "Mycena");
  assert.equal(Inat.taxonLabel({ name: "Amanita muscaria", rank: "complex" }), "Amanita muscaria (complex)");
  const both = [{ id: 1, name: "Mycena", rank: "genus" }, { id: 2, name: "Mycena", rank: "section" }];
  assert.equal(Inat.taxonMatch(both, "Mycena", "genus").id, 1);
  assert.equal(Inat.taxonMatch(both, "Mycena"), null);
});

test("what decides where Vision runs: every comment and ID remark, whole", () => {
  const { notLocal } = require("../extension/lib/vision-view.js");
  const o = Object.assign(obs(), { description: "", ofvs: [], comments: [], identifications: [] });
  const why = (more) => notLocal(Inat.observationInfo(Object.assign({}, o, more)));
  assert.equal(why({}), "");
  const nice = Array(10).fill({ body: "Nice" });
  assert.match(why({ comments: [...nice, { body: "Will be sequenced" }] }), /may be sequenced/, "the eleventh");
  assert.match(why({ comments: [{ body: "x ".repeat(300) + "voucher" }] }), /may be sequenced/, "beyond what the card keeps");
  assert.match(why({ identifications: [{ body: "DNA says so", taxon: { name: "Russula", rank: "genus" } }] }), /may be sequenced/);
  assert.equal(why({ comments: [{ body: "DNA", hidden: true }] }), "");
});
