// The split [Vision | Codex] button and the result card. Everything lives in shadow
// roots so Facebook's CSS can't touch it, and every piece of text from Facebook,
// Vision or Codex goes in through textContent, never innerHTML.
(function (root) {
  "use strict";

  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .bar { display: flex; justify-content: flex-end; padding: 4px 12px; }
  .split { display: inline-flex; border: 1px solid #b9a27a; border-radius: 16px; overflow: hidden; background: #fbf7ef; }
  .split button { all: unset; cursor: pointer; font-size: 12.5px; font-weight: 600; color: #5b4321; padding: 4px 11px; line-height: 18px; }
  .split button + button { border-left: 1px solid #b9a27a; }
  .split button:hover { background: #f1e6d1; }
  .split button.running { color: #8a6d00; }
  .split button.done { color: #1e6b33; }
  .split button.error { color: #a32020; }
  .card { position: fixed; top: 64px; right: 12px; width: 400px; max-height: calc(100vh - 80px); overflow: auto;
          z-index: 2147483000; background: #fff; color: #1c1e21; border: 1px solid #ccd0d5; border-radius: 10px;
          box-shadow: 0 8px 28px rgba(0,0,0,.25); font-size: 13.5px; line-height: 1.4; }
  /* In iNaturalist's Identify modal (90% of the window, next/close buttons in the
     right margin): stay inside the right column, clear of the ID form below. */
  .card.inmodal { top: calc(5vh + 44px); right: calc(5vw + 12px); width: 380px; max-height: 58vh; }
  .head { position: sticky; top: 0; background: #fbf7ef; border-bottom: 1px solid #e4d9c4; padding: 8px 10px;
          display: flex; align-items: center; gap: 8px; z-index: 1; }
  .head .title { font-weight: 700; flex: 1; color: #5b4321; }
  .x { all: unset; cursor: pointer; font-size: 18px; padding: 0 6px; color: #65676b; }
  .sec { padding: 8px 10px; border-bottom: 1px solid #eee; }
  .sec h3 { margin: 0 0 6px; font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: #65676b;
            display: flex; align-items: center; gap: 6px; }
  .sec h3 .grow { flex: 1; }
  .muted { color: #65676b; font-size: 12px; }
  .thumbs { display: flex; gap: 4px; flex-wrap: wrap; margin: 4px 0; }
  .thumbs img { width: 44px; height: 44px; object-fit: cover; border-radius: 4px; border: 1px solid #ddd; }
  .row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 3px 0; }
  .row .lbl { font-weight: 600; min-width: 40px; }
  button.b { all: unset; cursor: pointer; font-size: 12px; padding: 2px 8px; border: 1px solid #ccd0d5; border-radius: 12px;
             color: #1c1e21; background: #f5f6f7; }
  button.b:hover { background: #e9ebee; }
  button.b.primary { background: #5b4321; color: #fff; border-color: #5b4321; }
  input[type=text], input[type=date] { font-size: 12.5px; padding: 3px 6px; border: 1px solid #ccd0d5; border-radius: 6px; }
  input[type=text] { flex: 1; min-width: 160px; }
  .picks { display: flex; flex-direction: column; gap: 3px; margin: 4px 0; }
  .picks button.b { white-space: normal; border-radius: 6px; text-align: left; }
  .answer { font-size: 15px; font-weight: 700; margin: 2px 0 6px; }
  .answer i, .name i { font-style: italic; }
  table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
  td { padding: 2px 4px; vertical-align: top; }
  td.p { text-align: right; width: 44px; font-variant-numeric: tabular-nums; }
  td.n { font-style: italic; }
  td.r { width: 64px; }
  tr.conf td.n { font-weight: 700; }
  .note { color: #8a5a00; font-size: 11.5px; font-style: normal; }
  .warn { background: #fff4d6; border: 1px solid #f0d58a; padding: 5px 7px; border-radius: 6px; margin: 4px 0; }
  .bad { background: #fde2e2; border: 1px solid #f3a6a6; padding: 5px 7px; border-radius: 6px; margin: 4px 0; }
  .err { color: #a32020; margin: 4px 0; }
  .prev ~ * { opacity: .5; }
  ul { margin: 4px 0 4px 18px; padding: 0; }
  li { margin: 2px 0; }
  .specs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 6px 0; }
  .spec { font-size: 11px; color: #1c1e21; text-decoration: none; }
  .spec img { width: 100%; height: 80px; object-fit: cover; border-radius: 4px; display: block; background: #eee; }
  .spec span { display: block; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .reply { background: #f0f2f5; border-radius: 8px; padding: 6px 8px; margin: 6px 0; white-space: pre-wrap; }
  .spin { display: inline-block; width: 12px; height: 12px; border: 2px solid #c9b48a; border-top-color: #5b4321;
          border-radius: 50%; animation: s 0.8s linear infinite; vertical-align: -2px; }
  @keyframes s { to { transform: rotate(360deg); } }
  a { color: #385898; }
  `;

  // h("div", {class: "x", onclick: fn}, child, "text", [more])
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    const add = (k) => {
      if (k == null || k === false) return;
      if (Array.isArray(k)) k.forEach(add);
      else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    };
    kids.forEach(add);
    return el;
  }

  function shadowHost(tag) {
    const host = document.createElement(tag);
    const shadow = host.attachShadow({ mode: "open" });
    shadow.append(h("style", {}, CSS));
    return { host, shadow };
  }

  function link(href, text) {
    return h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
  }

  // ------------------------------------------------------------ split button

  function toolLabel(name, t) {
    if (!t || t.status === "idle") return name;
    if (t.status === "running") return `${name} ${t.elapsed != null ? t.elapsed + "s" : "…"}`;
    if (t.status === "done") return `${name} ✓`;
    return `${name} ⚠`;
  }

  function createBar(st, act) {
    const { host, shadow } = shadowHost("fbv-bar");
    host.style.display = "block";
    const v = h("button", { title: "Identify with MycoMap Vision", onclick: (e) => { stop(e); act.clickTool(st, "vision"); } });
    const c = h("button", { title: "Identify with Codex (reads the post text too)", onclick: (e) => { stop(e); act.clickTool(st, "codex"); } });
    shadow.append(h("div", { class: "bar" }, h("div", { class: "split" }, v, c)));
    const bar = {
      host,
      update() {
        v.textContent = "🍄 " + toolLabel("Vision", st.vision);
        v.className = st.vision.status;
        c.textContent = toolLabel("Codex", st.codex);
        c.className = st.codex.status;
      },
    };
    bar.update();
    return bar;
  }

  function stop(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  // ------------------------------------------------------------ card

  class Card {
    constructor(act) {
      this.act = act;
      this.st = null;
      this.editing = false;
      this.picks = null; // geocoder results while editing
      const { host, shadow } = shadowHost("fbv-card");
      this.host = host;
      this.shadow = shadow;
      // Keep Facebook's keyboard shortcuts away from our inputs.
      for (const ev of ["keydown", "keyup", "keypress"]) host.addEventListener(ev, (e) => e.stopPropagation());
      this.box = h("div", { class: "card" });
      this.metaSec = h("div", { class: "sec" });
      this.visionSec = h("div", { class: "sec" });
      this.codexSec = h("div", { class: "sec" });
      this.title = h("span", { class: "title" }, /inaturalist/.test(location.hostname) ? "🍄 Vision" : "Facebook Vision");
      this.box.append(
        h("div", { class: "head" }, this.title,
          h("button", { class: "b", onclick: () => act.openOptions(), title: "Settings" }, "⚙"),
          h("button", { class: "x", onclick: () => this.hide(), title: "Close" }, "×")),
        this.metaSec, this.visionSec, this.codexSec);
      shadow.append(this.box);
    }

    show(st) {
      if (this.st !== st) {
        this.editing = false;
        this.picks = null;
      }
      this.st = st;
      const parent = (this.act.cardParent && this.act.cardParent()) || document.body;
      if (this.host.parentNode !== parent) parent.append(this.host);
      this.box.classList.toggle("inmodal", parent !== document.body);
      this.render();
    }

    hide() {
      this.host.remove();
      this.st = null;
    }

    isShowing(st) {
      return this.host.isConnected && this.st === st;
    }

    render() {
      this.renderMeta();
      this.renderVision();
      this.renderCodex();
    }

    // -------------------------------------------------- photos, place, date
    renderMeta() {
      const st = this.st, act = this.act;
      const info = st.info;
      const sec = this.metaSec;
      sec.replaceChildren();
      const inat = info.site === "inat";
      if (inat) sec.append(h("div", { class: "muted" }, link(info.url, info.heading)));
      else if (info.groupName) sec.append(h("div", { class: "muted" }, info.groupName));
      const n = info.photos.length;
      sec.append(h("div", { class: "thumbs" }, (info.thumbs || info.photos).slice(0, 10).map((src) => h("img", { src, alt: "" }))));
      sec.append(h("div", { class: "muted" },
        `${n} photo${n === 1 ? "" : "s"} in the ${inat ? "observation" : "post"}`,
        info.hiddenCount ? ` (Facebook didn't load ${info.hiddenCount} more; open the post to include them)` : ""));
      const nc = info.comments.length;
      sec.append(h("div", { class: "muted", title: info.text || "" },
        info.text ? `${inat ? "Notes" : "Post text"}: “${info.text.length > 90 ? info.text.slice(0, 90) + "…" : info.text}”` : (inat ? "No notes" : "No post text found"),
        ` · ${nc} comment${nc === 1 ? "" : "s"} read`,
        inat && info.codexExtra ? ` · ${info.codexExtra.current_identifications.length} IDs` : ""));

      // place
      const p = st.place;
      const srcName = { group: "group default", typed: "you", saved: "saved", codex: "from Codex", coords: "coordinates", inat: "observation" };
      const placeRow = h("div", { class: "row" }, h("span", { class: "lbl" }, "Place"));
      if (p) {
        placeRow.append(h("span", {}, shortLabel(p.label)), h("span", { class: "muted" }, `(${srcName[p.source] || p.source})`));
      } else placeRow.append(h("span", { class: "muted" }, "none (Vision uses photos and date only)"));
      if (!this.editing) placeRow.append(h("button", { class: "b", onclick: () => { this.editing = true; this.renderMeta(); } }, p ? "Change" : "Set"));
      if (p) placeRow.append(h("button", { class: "b", onclick: () => act.clearPlace(st) }, "Clear"));
      if (p && p.source === "group" && info.groupId) {
        placeRow.append(h("button", { class: "b", onclick: () => act.forgetGroupPlace(st) }, "Stop using for this group"));
      }
      sec.append(placeRow);
      if (this.editing) sec.append(this.placeEditor());

      // date
      const date = h("input", { type: "date", value: st.date || "" });
      date.addEventListener("change", () => act.setDate(st, date.value || null));
      sec.append(h("div", { class: "row" }, h("span", { class: "lbl" }, "Date"), date,
        h("span", { class: "muted" }, st.date ? ({ post: "(post date)", observed: "(observed)", today: "(today)" }[st.dateFrom] || "") : "(none: not sent)"),
        !st.date ? h("button", { class: "b", onclick: () => act.setDate(st, today()) }, "Today") : null));
    }

    placeEditor() {
      const st = this.st, act = this.act;
      const wrap = h("div", {});
      const input = h("input", { type: "text", placeholder: "Place name, or lat, lng" });
      const groupBox = h("input", { type: "checkbox" });
      const saveBox = h("input", { type: "checkbox" });
      const status = h("div", { class: "muted" });
      const picksEl = h("div", { class: "picks" });
      const choose = (place) => {
        this.editing = false;
        this.picks = null;
        act.setPlace(st, place, { group: groupBox.checked, save: saveBox.checked });
      };
      const find = async () => {
        const q = input.value.trim();
        if (!q) return;
        const coords = parseCoords(q);
        if (coords) return choose({ label: `${coords.lat}, ${coords.lng}`, lat: coords.lat, lng: coords.lng, source: "coords" });
        status.textContent = "Looking up…";
        const r = await act.geocode(q);
        if (!r.ok) {
          status.textContent = r.error;
          return;
        }
        status.textContent = r.results.length ? "Pick one:" : "Nothing found. Try a county, state or country.";
        picksEl.replaceChildren(...r.results.map((x) =>
          h("button", { class: "b", onclick: () => choose({ ...x, source: "typed" }) }, x.label)));
      };
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); find(); } });
      wrap.append(h("div", { class: "row" }, input,
        h("button", { class: "b primary", onclick: find }, "Find"),
        h("button", { class: "b", onclick: () => { this.editing = false; this.renderMeta(); } }, "Cancel")));
      wrap.append(status, picksEl);
      const saved = act.savedPlaces();
      if (saved.length) {
        wrap.append(h("div", { class: "muted" }, "Saved places:"),
          h("div", { class: "row" }, saved.map((x) => h("button", { class: "b", onclick: () => choose({ ...x, source: "saved" }) }, shortLabel(x.label)))));
      }
      if (st.info.groupId) {
        wrap.append(h("label", { class: "row muted" }, groupBox,
          `Use for every post in ${st.info.groupName ? "“" + st.info.groupName + "”" : "this group"}`));
      }
      wrap.append(h("label", { class: "row muted" }, saveBox, "Add to my saved places"));
      setTimeout(() => input.focus(), 0);
      return wrap;
    }

    // -------------------------------------------------- Vision
    renderVision() {
      const st = this.st, act = this.act, t = st.vision;
      const sec = this.visionSec;
      sec.replaceChildren();
      const runLabel = t.status === "idle" ? "Run" : "Run again";
      sec.append(h("h3", {}, h("span", { class: "grow" }, "MycoMap Vision"),
        t.status === "running" ? h("span", { class: "spin" }) :
          h("button", { class: "b", onclick: () => act.runVision(st) }, runLabel)));
      if (t.status === "idle") {
        sec.append(h("div", { class: "muted" }, "Not run yet."));
        return;
      }
      if (t.status === "running") {
        if (!t.data) {
          sec.append(h("div", { class: "muted" }, "Asking Vision…"));
          return;
        }
        // The answer still shown was asked with the place and date as they were: say
        // so, and dim it, until the new one comes.
        sec.append(h("div", { class: "muted prev" }, "Asking Vision again… Until it answers, the dimmed answer below is the previous one."));
      }
      if (t.status === "error") {
        sec.append(h("div", { class: "err" }, t.error));
        if (t.needsKey) sec.append(h("button", { class: "b", onclick: () => act.openOptions() }, "Open settings"));
        return;
      }
      const v = FBVVision.view(t.data);
      if (v.verdict) sec.append(h("div", { class: v.verdict.level }, v.verdict.text));
      sec.append(h("div", { class: "answer" }, v.answer
        ? [h("i", {}, v.answer.name), ` · ${v.answer.rank} · ${v.answer.pct}%`]
        : "No confident answer"));
      const table = (title, rows) => rows.length ? [
        h("div", { class: "muted" }, title),
        h("table", {}, rows.map((r) => h("tr", { class: r.confident ? "conf" : "" },
          h("td", { class: "n" }, r.name, r.note ? h("div", { class: "note" }, r.note) : null),
          h("td", { class: "p" }, r.pct == null ? "" : `${r.pct}%`),
          h("td", { class: "muted r" }, r.refs != null ? `${r.refs} refs` : "")))),
      ] : null;
      sec.append(h("div", {}, table("Species", v.species), table("Genus", v.genus), table("Family", v.family)));
      if (v.hints.length) sec.append(h("ul", {}, v.hints.map((x) => h("li", { class: "muted" }, x))));
      const specs = v.specimens.filter((s) => s.photoUrl && s.recordUrl);
      if (specs.length) {
        sec.append(h("div", { class: "muted" }, "Closest DNA-verified specimens:"),
          h("div", { class: "specs" }, specs.map((s) => {
            const img = h("img", { src: s.photoUrl, alt: s.name, loading: "lazy" });
            img.addEventListener("error", () => img.remove());
            return h("a", { class: "spec", href: s.recordUrl, target: "_blank", rel: "noopener noreferrer", title: s.owner ? `Photo: ${s.owner}` : "" },
              img, h("span", {}, s.name));
          })));
      }
      sec.append(h("div", { class: "muted" }, v.context));
      sec.append(h("div", { class: "row" },
        v.speciesUrl ? link(v.speciesUrl, "Species page") : null,
        h("span", { class: "muted", style: "flex:1" }, v.usage),
        h("button", { class: "b", onclick: (e) => act.copy(FBVVision.summaryText(v), e.target) }, "Copy")));
    }

    // -------------------------------------------------- Codex
    renderCodex() {
      const st = this.st, act = this.act, t = st.codex;
      const sec = this.codexSec;
      sec.replaceChildren();
      sec.append(h("h3", {}, h("span", { class: "grow" }, "Codex"),
        t.status === "running"
          ? [h("span", { class: "spin" }), h("button", { class: "b", onclick: () => act.cancelCodex(st) }, "Cancel")]
          : h("button", { class: "b", onclick: () => act.runCodex(st) }, t.status === "idle" ? "Run" : "Run again")));
      if (t.status === "idle") {
        sec.append(h("div", { class: "muted" }, st.info.site === "inat"
          ? "Not run yet. Codex reads the photos, notes, place, date, observation fields, IDs and comments (about 20–60 s)."
          : "Not run yet. Codex reads the photos, the post text, the group name and visible comments (about 20–60 s)."));
        return;
      }
      if (t.status === "running") {
        sec.append(h("div", { class: "muted" }, `${t.phase || "Codex is looking…"} ${t.elapsed != null ? t.elapsed + " s" : ""}`));
        return;
      }
      if (t.status === "error") {
        sec.append(h("div", { class: "err" }, t.error));
        return;
      }
      const d = t.data || {};
      sec.append(h("div", { class: "answer" }, d.name
        ? [h("i", {}, d.name), d.rank ? ` · ${d.rank}` : "", d.common_name ? ` · ${d.common_name}` : ""]
        : "No identification"));
      if (d.evidence) sec.append(h("div", {}, d.evidence));
      if (d.alternatives && d.alternatives.length) {
        sec.append(h("div", { class: "muted" }, "Alternatives:"), h("ul", {}, d.alternatives.map((a) => h("li", {}, a))));
      }
      if (d.missing_evidence) sec.append(h("div", {}, h("b", {}, "Would help: "), d.missing_evidence));
      if (d.reply_comment) {
        sec.append(h("div", { class: "reply" }, d.reply_comment),
          h("div", { class: "row" }, h("button", { class: "b", onclick: (e) => act.copy(d.reply_comment, e.target) }, st.info.site === "inat" ? "Copy comment" : "Copy reply")));
      }
      const g = d.place_guess || {};
      if (g.text && !(st.place && st.place.source === "inat")) {
        const same = st.place && st.place.source === "codex" && st.place.query === g.text;
        sec.append(h("div", { class: "row" },
          h("span", {}, "📍 Codex thinks: ", h("b", {}, g.text)),
          same ? h("span", { class: "muted" }, "(in use)") :
            h("button", { class: "b primary", onclick: (e) => act.useCodexPlace(st, g.text, e.target) }, "Use for Vision")));
        if (g.basis) sec.append(h("div", { class: "muted" }, g.basis));
      }
      sec.append(h("div", { class: "muted" }, [d._model, d._seconds != null ? `${d._seconds} s` : ""].filter(Boolean).join(" · ")));
    }
  }

  function shortLabel(label) {
    const parts = String(label || "").split(",").map((s) => s.trim()).filter(Boolean);
    return parts.length > 3 ? parts.slice(0, 2).concat(parts.slice(-1)).join(", ") : parts.join(", ");
  }

  function parseCoords(q) {
    const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
    if (!m) return null;
    const lat = Number(m[1]), lng = Number(m[2]);
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat, lng };
  }

  function today() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  root.FBVUi = { createBar, Card, parseCoords, shortLabel };
})(window);
