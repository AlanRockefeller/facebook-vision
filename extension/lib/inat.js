// Everything the extension knows about iNaturalist. The page tells us only which
// observation is open (the modal's permalink, or the URL of an observation page);
// photos, place, date and text come from the public API (api.inaturalist.org),
// fetched by the background page without cookies, so only public data is used.
// Loaded by the background page and by the iNaturalist content script.
(function (root) {
  "use strict";

  const OBS_PATH = /^\/observations\/(\d+)\/?$/;
  const MAX_IDS = 12;
  const MAX_COMMENTS = 10;
  const MAX_FIELDS = 15;
  const FIELD_CHARS = 200;

  // ------------------------------------------------------------ page (content script)

  function idFromHref(href) {
    try {
      const m = OBS_PATH.exec(new URL(href, "https://www.inaturalist.org/").pathname);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  // The observation the user is looking at: { id, modal, anchor } or null.
  // In Identify that's the open ObservationModal (React reuses it for next/prev, so
  // always re-read the id). On an observation's own page it's the URL.
  function currentObservation(doc, loc) {
    for (const modal of doc.querySelectorAll(".ObservationModal")) {
      const link = modal.querySelector("a.permalink[href]") || modal.querySelector('.obs-modal-header a[href*="/observations/"]');
      const id = link && idFromHref(link.getAttribute("href"));
      if (id) return { id, modal, anchor: modal.querySelector(".obs-modal-header") };
    }
    const m = OBS_PATH.exec((loc && loc.pathname) || "");
    if (m) return { id: m[1], modal: null, anchor: null };
    return null;
  }

  // ------------------------------------------------------------ moving through Identify

  // The page's observations in order, { id, link } each: Identify keeps its grid
  // behind the open modal, and a click on a tile's photo opens that observation.
  function gridTiles(doc) {
    return [...doc.querySelectorAll(".ObservationsGrid .ObservationsGridItem a.media[href]")]
      .map((link) => ({ id: idFromHref(link.getAttribute("href")), link })).filter((t) => t.id);
  }

  // The modal's ‹ and › buttons.
  function navButtons(modal) {
    return {
      prev: modal.querySelector(".nav-buttons .nav-button:not(.next):not(.close-button)"),
      next: modal.querySelector(".nav-buttons .nav-button.next"),
    };
  }

  // ------------------------------------------------------------ tagging (the card's T)

  // The signed-in user, from the CURRENT_USER that iNaturalist writes into the page.
  function currentUser(doc) {
    for (const s of doc.querySelectorAll("script:not([src])")) {
      const m = /CURRENT_USER\s*=\s*\{\s*id:\s*(\d+),\s*login:\s*'([\w-]+)'/.exec(s.textContent);
      if (m) return { id: Number(m[1]), login: m[2] };
    }
    return null;
  }

  // The ID form showing for this observation: Identify's (React keeps it, collapsed,
  // while hidden) or the ID tab on an observation's own page.
  function idForm(scope) {
    return scope.querySelector(".IdentificationForm:not(.collapse)") ||
      scope.querySelector(".comment_id_panel .tab-pane.active.id_tab");
  }

  // The taxon chosen in that form but not yet saved, { id, name }, or null. iNat's
  // picker keeps the hidden taxon_id, and puts the chosen name back when you leave
  // the field, so the two agree once you've clicked away.
  function proposedTaxon(scope) {
    const f = idForm(scope);
    if (!f) return null;
    const id = f.querySelector("input[name='taxon_id']");
    const name = f.querySelector("input[name='taxon_name']");
    return id && /^\d+$/.test(id.value) && name && name.value.trim() ? { id: Number(id.value), name: clip(name.value, 60) } : null;
  }

  // Bring up Identify's ID form: its Info tab if another is showing, then Add ID.
  // iNaturalist may draw it a moment later. False when there's no such button.
  function openIdForm(modal) {
    const icon = modal.querySelector(".tools button .icon-identification");
    const b = icon && icon.closest("button");
    if (!b || b.disabled) return false;
    const tab = b.closest(".inat-tab");
    if (tab && !tab.classList.contains("active")) {
      const first = modal.querySelector(".inat-tabs li:first-child > *"); // Info
      if (first) first.click();
    }
    if (!idForm(modal)) b.click();
    return true;
  }

  // Is the ID form open, in the tab that's showing?
  function idFormShown(scope) {
    const f = idForm(scope);
    const tab = f && f.closest(".inat-tab");
    return !!f && (!tab || tab.classList.contains("active"));
  }

  // A name as iNaturalist writes it: no rank below species, so Amanita muscaria
  // subsp. flavivolvata is Amanita muscaria flavivolvata. Of several, the lowest stays.
  function plainName(name) {
    return String(name).trim().replace(/\s+/g, " ")
      .replace(/^([A-Z][a-z-]+ (?:× ?|x )?[a-z][a-z-]+)(?: (?:subspecies|subsp|ssp|variety|varietas|var|subvar|forma|form|fo|f|subf)\.? ([a-z][a-z-]+))+(?= |$)/, "$1 $2");
  }

  // Of the API's /taxa results, the one with exactly this name, else the one that had
  // it before (a provisional name since described). Null when there's none, or several;
  // a rank, if known, tells the genus Mycena from the section Mycena.
  function taxonMatch(results, name, rank) {
    const norm = (n) => plainName(String(n || "").replace(/[‘’]/g, "'")).toLowerCase();
    const want = norm(name);
    for (const key of ["name", "matched_term"]) {
      let found = (results || []).filter((t) => norm(t[key]) === want);
      if (found.length > 1 && rank) found = found.filter((t) => t.rank === rank);
      if (found.length) return found.length === 1 ? found[0] : null;
    }
    return null;
  }

  // The finest taxon that holds them all: the last id the lists share from the top.
  // Each list is a taxon's ancestor ids from the top down, its own last. Null for none.
  function commonTaxon(lists) {
    let last = null;
    for (let i = 0; lists.length && lists.every((l) => l[i] != null && l[i] === lists[0][i]); i++) last = lists[0][i];
    return last;
  }

  // A taxon as you'd write it: "Mycena (section Calodontes)", "Amanita muscaria (complex)".
  // ancestors: the API's, for the genus.
  function taxonLabel(t) {
    if (t.rank === "complex") return `${t.name} (complex)`;
    if (!/^(subgenus|section|subsection)$/.test(t.rank)) return t.name;
    const genus = (t.ancestors || []).find((a) => a.rank === "genus");
    return genus ? `${genus.name} (${t.rank} ${t.name})` : `${t.rank} ${t.name}`;
  }

  // Put a name in the open ID form's species box, as typing it would: iNaturalist
  // lists its matches and you pick one. False when no ID form is open.
  function fillTaxonName(scope, name) {
    const f = idForm(scope);
    let box = f && f.querySelector("input[name='taxon_name']");
    if (!box || box.disabled) return false;
    // Save posts the taxon picked last, whatever the box says since, so drop that
    // pick with the box's own ×. If it can't be dropped, leave the form alone.
    const clear = f.querySelector(".ac-chooser .searchclear");
    if (clear) clear.click();
    const id = f.querySelector("input[name='taxon_id']");
    if (id && id.value) return false;
    box = f.querySelector("input[name='taxon_name']"); // in case the × redrew it
    if (!box) return false;
    const W = box.ownerDocument.defaultView;
    box.focus(); // its list of matches opens only while it has the focus
    Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype, "value").set.call(box, plainName(name));
    box.dispatchEvent(new W.Event("input", { bubbles: true }));
    return true;
  }

  // iNaturalist's list of matches, once it's up: the entry for exactly this name, to
  // click. Null when there's none (a synonym, a provisional name), when two taxa
  // share the name, or when you've already moved to an entry yourself. With a taxon's
  // id, the entry for that taxon.
  const GROUPS = /^(complex|subgenus|section|subsection)$/i; // can share a species' or genus's name
  function taxonChoice(doc, name, id) {
    const menu = [...doc.querySelectorAll("ul.ac-menu")].find((m) => m.style.display !== "none" && m.querySelector("li.ac-result"));
    if (!menu || menu.querySelector("li.active")) return null;
    if (id) {
      const ac = menu.querySelector(`li.ac-result .ac[data-taxon-id="${Number(id)}"]`);
      return ac && ac.querySelector(".ac-label");
    }
    const want = plainName(name);
    const found = [...menu.querySelectorAll("li.ac-result .ac[data-taxon-id]")].filter((ac) => {
      // The name is in the title or, under a common name, in the subtitle. Above
      // species it has its rank before it; a bare title has its rank as subtitle.
      const spans = [...ac.querySelectorAll(".title, .subtitle")].map((s) => s.textContent.trim().replace(/\s+/g, " "));
      const at = spans.findIndex((t) => t === want || (t.endsWith(" " + want) && !t.slice(0, -want.length - 1).includes(" ")));
      if (at < 0) return false;
      const rank = spans[at] === want ? spans[1 - at] || "" : spans[at].slice(0, -want.length - 1);
      return !GROUPS.test(rank);
    });
    return found.length === 1 ? found[0].querySelector(".ac-label") : null;
  }

  // The text box that is open: the ID's remark, else the comment box.
  function commentBox(scope) {
    const f = idForm(scope) || scope.querySelector(".CommentForm:not(.collapse)") ||
      scope.querySelector(".comment_id_panel .tab-pane.active");
    return (f && f.querySelector("textarea")) || null;
  }

  // The boxes open for editing an ID or comment you've already posted.
  const editBoxes = (scope) => [...scope.querySelectorAll(".edit-comment-id textarea")];

  // Which box the focused element belongs to, with the edit boxes open at that
  // moment: { box, open }, or null when it isn't one we'd write in. Anywhere in
  // the ID form counts as its remark.
  function boxFocus(scope, el) {
    const open = editBoxes(scope);
    const f = idForm(scope);
    const main = commentBox(scope);
    const box = open.includes(el) ? el : main && (el === main || (f && f.contains(el))) ? main : null;
    return box && { box, open };
  }

  // The box you're writing in. Pressing T takes the focus, so this goes by the last
  // boxFocus: an edit box opened since then, else that box if it's still open, else
  // any open edit box, else the ID's remark or the comment box.
  function activeBox(scope, last) {
    const open = editBoxes(scope);
    const main = commentBox(scope);
    const newer = last ? open.filter((b) => !last.open.includes(b)) : open;
    if (newer.length) return newer.pop();
    if (last && (last.box === main || open.includes(last.box))) return last.box;
    return open.pop() || main;
  }

  // Is a comment (or an ID's remark, or an edit of either) being written? Yes with
  // the focus in its box, or with text in an open one when the focus has gone
  // elsewhere; but not with the focus in the ID form's species box.
  function writingComment(scope) {
    const el = scope.ownerDocument ? scope.ownerDocument.activeElement : scope.activeElement;
    const boxes = [commentBox(scope), ...editBoxes(scope)].filter(Boolean);
    if (boxes.includes(el)) return true;
    const f = idForm(scope);
    if (f && el && el === f.querySelector("input[name='taxon_name']")) return false;
    return boxes.some((b) => b.value.trim());
  }

  // Identify's Comment button, which opens its comment box.
  function openCommentBox(scope) {
    const b = scope.querySelector(".comment-btn");
    if (b) b.click();
    return !!b;
  }

  const isMe = (me, p) => p.userId === me.id || p.login.toLowerCase() === me.login.toLowerCase();

  // The taxon of the user's latest ID that still stands, { id, name }, or null. A
  // withdrawn ID isn't a name they're proposing.
  function lastTaxonOf(activity, me) {
    const last = activity.ids.filter((i) => i.current && isMe(me, i)).sort((a, b) => a.at - b.at).pop();
    return last ? { id: last.taxonId, name: last.taxonName } : null;
  }

  // Everyone who commented or added an ID, in order of their first word, except
  // the user and anyone whose standing ID is the target taxon or finer.
  function mentionTargets(activity, me, target) {
    const agree = new Set(activity.ids
      .filter((i) => i.current && (i.taxonId === target || i.ancestorIds.includes(target)))
      .map((i) => i.userId));
    const seen = new Set();
    const out = [];
    for (const p of [...activity.ids, ...activity.comments].sort((a, b) => a.at - b.at)) {
      if (seen.has(p.userId) || agree.has(p.userId) || isMe(me, p)) continue;
      seen.add(p.userId);
      out.push(p.login);
    }
    return out;
  }

  // Add @mentions for the logins not already in the box, at its end. React keeps
  // the text in its state, so set it the way typing does. Returns how many it added.
  function addMentions(box, logins) {
    const have = new Set([...box.value.matchAll(/@([\w-]+)/g)].map((m) => m[1].toLowerCase()));
    const add = logins.filter((l) => !have.has(l.toLowerCase()));
    if (!add.length) return 0;
    const v = box.value;
    const next = v + (v && !/\s$/.test(v) ? " " : "") + add.map((l) => "@" + l).join(" ") + " ";
    const W = box.ownerDocument.defaultView;
    Object.getOwnPropertyDescriptor(W.HTMLTextAreaElement.prototype, "value").set.call(box, next);
    box.dispatchEvent(new W.Event("input", { bubbles: true }));
    box.focus();
    box.setSelectionRange(next.length, next.length);
    return add.length;
  }

  // ------------------------------------------------------------ API (background)

  // square.jpg (75 px) -> large.jpg (1024) or original.jpg (≤2048).
  function photoUrl(url, size) {
    return String(url || "").replace(/\/(square|thumb|small|medium|large|original)\.(\w+)(\?.*)?$/, `/${size}.$2$3`);
  }

  function clip(s, n) {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length <= n ? s : s.slice(0, n - 1) + "…";
  }

  function taxonText(t) {
    if (!t || !t.name) return "";
    const rank = t.rank && t.rank !== "species" ? `${t.rank} ` : "";
    const common = t.preferred_common_name ? ` (${t.preferred_common_name})` : "";
    return `${rank}${t.name}${common}`;
  }

  function coords(obs) {
    const g = obs.geojson && obs.geojson.coordinates;
    if (Array.isArray(g) && Number.isFinite(g[0]) && Number.isFinite(g[1])) return { lat: g[1], lng: g[0] };
    const m = /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*$/.exec(obs.location || "");
    if (m && Number.isFinite(Number(m[1])) && Number.isFinite(Number(m[2]))) return { lat: Number(m[1]), lng: Number(m[2]) };
    return null;
  }

  function placeOf(obs) {
    const c = coords(obs);
    if (!c) return null;
    const obscured = !!(obs.obscured || obs.geoprivacy === "obscured" || obs.taxon_geoprivacy === "obscured");
    const acc = Number(obs.public_positional_accuracy || obs.positional_accuracy) || 0;
    const name = clip(obs.place_guess, 120) || `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}`;
    let note = "";
    if (obscured) note = "obscured, about 20 km";
    else if (acc >= 1000) note = `±${Math.round(acc / 1000)} km`;
    return { label: name + (note ? ` (${note})` : ""), lat: c.lat, lng: c.lng, source: "inat", obscured };
  }

  // Hosts the extension may download from (see the manifest). Anything else, such
  // as the placeholder for a photo removed for copyright, is skipped.
  const PHOTO_HOSTS = /^https:\/\/(inaturalist-open-data\.s3\.amazonaws\.com|static\.inaturalist\.org)\/photos\//;

  // Who added IDs and comments, for tagging. Hidden ones and spam don't count.
  function activityOf(obs) {
    const ok = (x) => x && x.user && x.user.login && x.user.id != null && !x.hidden && !x.spam;
    // Times as numbers: the API's strings can carry different UTC offsets.
    const person = (x) => {
      const t = Date.parse(String(x.created_at || ""));
      return { userId: x.user.id, login: x.user.login, at: Number.isFinite(t) ? t : 0 };
    };
    return {
      ids: (obs.identifications || []).filter((i) => ok(i) && i.taxon).map((i) => Object.assign(person(i), {
        taxonId: i.taxon.id,
        taxonName: clip(i.taxon.name, 60),
        ancestorIds: Array.isArray(i.taxon.ancestor_ids) ? i.taxon.ancestor_ids : [],
        current: i.current !== false,
      })),
      comments: (obs.comments || []).filter(ok).map(person),
    };
  }

  // The ITS barcodes in the observation fields ("DNA Barcode ITS", "... ITS #2"),
  // as bare bases. Anything that isn't a sequence ("Use this no.") is skipped.
  function barcodesOf(obs) {
    const out = [];
    for (const f of obs.ofvs || []) {
      if (!f || !/DNA Barcode ITS/i.test(f.name || "")) continue;
      const bases = String(f.value || "").split(/[\r\n]+/).filter((l) => !/^\s*>/.test(l)).join("").replace(/[\s\d-]/g, "").toUpperCase();
      if (!/^[ACGTURYSWKMBDHVN]{100,5000}$/.test(bases) || out.some((b) => b.bases === bases)) continue;
      out.push({ field: clip(f.name, 60), bases });
    }
    return out.slice(0, 4);
  }

  // The observation's MycoMap BLAST page, from its field.
  function blastPageOf(obs) {
    const f = (obs.ofvs || []).find((x) => x && x.name === "MycoMap BLAST Results");
    const url = f ? String(f.value || "").trim() : "";
    return /^https:\/\/(www\.)?mycomap\.(com|org)\/\S*$/.test(url) ? url : null;
  }

  // The API's observation -> the shape core.js keeps per post.
  function observationInfo(obs) {
    const photos = (obs.photos || []).filter((p) => p && PHOTO_HOSTS.test(p.url || "") && !p.hidden);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(obs.observed_on || "") ? obs.observed_on : null;
    const ids = (obs.identifications || [])
      .filter((i) => i && i.current !== false && i.taxon)
      .slice(-MAX_IDS)
      .map((i) => {
        const who = (i.user && i.user.login) || "someone";
        const own = i.own_observation ? " (observer)" : "";
        const body = i.body ? `: ${clip(i.body, 300)}` : "";
        return `${who}${own}: ${taxonText(i.taxon)}${body}`;
      });
    const comments = (obs.comments || [])
      .filter((c) => c && c.body && !c.hidden)
      .slice(0, MAX_COMMENTS)
      .map((c) => `${(c.user && c.user.login) || "someone"}: ${clip(c.body, 300)}`);
    const fields = (obs.ofvs || [])
      .filter((f) => f && f.name && f.value != null && f.value !== "")
      .slice(0, MAX_FIELDS)
      .map((f) => `${clip(f.name, 80)}: ${clip(f.value, FIELD_CHARS)}`);
    const login = (obs.user && obs.user.login) || "";
    const place = placeOf(obs);
    return {
      postId: `inat:${obs.id}`,
      site: "inat",
      obsId: String(obs.id),
      url: `https://www.inaturalist.org/observations/${obs.id}`,
      heading: [`Observation ${obs.id}`, login && `by ${login}`, taxonText(obs.taxon)].filter(Boolean).join(" · "),
      groupId: "",
      groupName: "",
      text: clip(obs.description, 4000),
      comments,
      photos: photos.map((p) => photoUrl(p.url, "original")), // Codex: up to 2048 px
      visionPhotos: photos.map((p) => photoUrl(p.url, "large")), // Vision uses 1024 px anyway
      thumbs: photos.map((p) => photoUrl(p.url, "square")),
      hiddenCount: 0,
      date,
      place,
      activity: activityOf(obs),
      barcodes: barcodesOf(obs),
      // Every comment and ID remark, whole: see FBVVision.notLocal.
      routeText: [...(obs.comments || []), ...(obs.identifications || [])].map((c) => (c && !c.hidden && c.body) || "").filter(Boolean),
      blastPage: blastPageOf(obs),
      codexExtra: {
        source: "inaturalist",
        current_identifications: ids,
        observation_fields: fields,
        place_name: clip(obs.place_guess, 200),
        coordinates: place ? `${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}${place.obscured ? " (obscured)" : ""}` : "",
        quality_grade: obs.quality_grade || "",
      },
    };
  }

  const api = {
    idFromHref, currentObservation, gridTiles, navButtons, photoUrl, observationInfo, placeOf,
    currentUser, proposedTaxon, plainName, taxonMatch, commonTaxon, taxonLabel, fillTaxonName, taxonChoice, openIdForm, idFormShown, commentBox, editBoxes, boxFocus, activeBox, openCommentBox, writingComment, lastTaxonOf, mentionTargets, addMentions,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FBVInat = api;
})(typeof window !== "undefined" ? window : globalThis);
