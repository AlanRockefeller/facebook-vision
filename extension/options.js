"use strict";
const $ = (id) => document.getElementById(id);
const store = browser.storage.local;

function el(tag, text, attrs) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  Object.assign(e, attrs || {});
  return e;
}

async function load() {
  const s = await store.get(["visionKey", "visionLocalKey", "codexModel", "codexEffort", "codexMaxPhotos", "savedPlaces", "groupPlaces", "skipAhead", "lookAlong"]);
  $("key").value = s.visionKey || "";
  $("localKey").value = s.visionLocalKey || "";
  $("model").value = s.codexModel || "";
  $("effort").value = s.codexEffort || "";
  $("maxPhotos").value = s.codexMaxPhotos || 6;
  $("skipAhead").checked = s.skipAhead !== false;
  $("lookAlong").checked = s.lookAlong !== false;
  renderPlaces(s.savedPlaces || [], s.groupPlaces || {});
}

// Only the place lists: unsaved edits in the fields above stay as they are.
async function loadPlaces() {
  const s = await store.get(["savedPlaces", "groupPlaces"]);
  renderPlaces(s.savedPlaces || [], s.groupPlaces || {});
}

// Remove from what's stored now, not from the list as drawn: a result card may
// have saved a place since this page was opened.
async function removeSaved(place) {
  const { savedPlaces = [] } = await store.get("savedPlaces");
  const i = savedPlaces.findIndex((p) => p.label === place.label && p.lat === place.lat && p.lng === place.lng);
  if (i >= 0) {
    savedPlaces.splice(i, 1);
    await store.set({ savedPlaces });
  }
  loadPlaces();
}

async function removeGroup(id) {
  const { groupPlaces = {} } = await store.get("groupPlaces");
  delete groupPlaces[id];
  await store.set({ groupPlaces });
  loadPlaces();
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.savedPlaces || changes.groupPlaces)) loadPlaces();
});

function renderPlaces(saved, groups) {
  const ul = $("saved");
  ul.replaceChildren();
  if (!saved.length) ul.append(el("li", "None yet.", { className: "muted" }));
  for (const p of saved) {
    const li = el("li", `${p.label} (${p.lat.toFixed(3)}, ${p.lng.toFixed(3)}) `);
    li.append(el("button", "Remove", { onclick: () => removeSaved(p) }));
    ul.append(li);
  }
  const gl = $("groups");
  gl.replaceChildren();
  const ids = Object.keys(groups);
  if (!ids.length) gl.append(el("li", "None yet.", { className: "muted" }));
  for (const id of ids) {
    const g = groups[id];
    const li = el("li", `${g.name || "group " + id}: ${g.label} `);
    li.append(el("button", "Remove", { onclick: () => removeGroup(id) }));
    gl.append(li);
  }
}

$("saveKey").onclick = async () => {
  await store.set({ visionKey: $("key").value.trim() });
  $("keyStatus").textContent = "Saved.";
  $("keyStatus").className = "ok";
};

$("testKey").onclick = async () => {
  const key = $("key").value.trim();
  if (!key) return;
  $("keyStatus").textContent = "Testing…";
  $("keyStatus").className = "muted";
  const r = await browser.runtime.sendMessage({ type: "usage", key });
  if (r.ok) {
    const u = r.data.usage;
    $("keyStatus").textContent = u ? `Works. Plan ${u.plan}: ${u.used}${u.limit ? " of " + u.limit : ""} used this month.` : "Works.";
    $("keyStatus").className = "ok";
  } else {
    $("keyStatus").textContent = r.error;
    $("keyStatus").className = "bad";
  }
};

$("saveLocal").onclick = async () => {
  await store.set({ visionLocalKey: $("localKey").value.trim() });
  $("localStatus").textContent = "Saved.";
  $("localStatus").className = "ok";
};

$("testLocal").onclick = async () => {
  const key = $("localKey").value.trim();
  if (!key) return;
  $("localStatus").textContent = "Testing…";
  $("localStatus").className = "muted";
  const r = await browser.runtime.sendMessage({ type: "localUsage", key });
  $("localStatus").textContent = r.ok ? "Works." : r.error;
  $("localStatus").className = r.ok ? "ok" : "bad";
};

$("saveCodex").onclick = async () => {
  const n = Math.max(1, Math.min(8, Number($("maxPhotos").value) || 6));
  await store.set({ codexModel: $("model").value.trim(), codexEffort: $("effort").value, codexMaxPhotos: n });
  $("codexStatus").textContent = "Saved.";
  $("codexStatus").className = "ok";
};

$("skipAhead").onchange = () => store.set({ skipAhead: $("skipAhead").checked });
$("lookAlong").onchange = () => store.set({ lookAlong: $("lookAlong").checked });

async function checkHelper() {
  const h = $("helper");
  h.textContent = "Checking the helper…";
  h.className = "muted";
  const r = await browser.runtime.sendMessage({ type: "helperPing" });
  if (!r.ok) {
    h.textContent = r.error;
    h.className = "bad";
  } else if (!r.data.codex) {
    h.textContent = "The helper runs, but it can't find the codex command.";
    h.className = "bad";
  } else if (!r.data.signed_in) {
    h.textContent = "The helper found Codex, but Codex isn't signed in. Run `codex login`.";
    h.className = "bad";
  } else {
    h.textContent = `Helper ready. Codex is signed in; default model ${r.data.model || "(Codex default)"}${r.data.effort ? ", effort " + r.data.effort : ""}.`;
    h.className = "ok";
  }
}
$("recheck").onclick = checkHelper;

load();
checkHelper();
