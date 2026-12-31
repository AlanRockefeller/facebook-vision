// The split [Vision | Codex] button and the result card. Everything lives in shadow
// roots so Facebook's CSS can't touch it, and every piece of text from Facebook,
// Vision or Codex goes in through textContent, never innerHTML.
(function (root) {
  "use strict";

  const CSS = `
  :host { all: initial; --edge: #b9a27a; --cream: #fbf7ef; --brown: #5b4321; --cream-hover: #f1e6d1; --running: #8a6d00; --ok: #1e6b33; --error: #a32020; --text: #1c1e21; --border: #ccd0d5; --head-edge: #e4d9c4; --muted: #65676b; --rule: #eee; --thumb-edge: #ddd; --btn: #f5f6f7; --btn-hover: #e9ebee; --note: #8a5a00; --warn-bg: #fff4d6; --warn-edge: #f0d58a; --bad-bg: #fde2e2; --bad-edge: #f3a6a6; --reply: #f0f2f5; --spin: #c9b48a; --link: #385898; --bg: #fff; --on-brown: #fff; --input-bg: #fff; }
  /* The page is dark (its own dark mode, or an extension such as Dark Reader). */
  :host(.fbv-dark) { --edge: #7a6646; --cream: #2b2620; --brown: #e3c999; --cream-hover: #3a3229; --running: #e0c060; --ok: #7fd197; --error: #ff8a80; --text: #e4e6eb; --border: #4a4d52; --head-edge: #4a4136; --muted: #a8abb0; --rule: #34373b; --thumb-edge: #4a4d52; --btn: #3a3b3c; --btn-hover: #4a4b4d; --note: #e8b65a; --warn-bg: #3d3418; --warn-edge: #7a6420; --bad-bg: #4a2222; --bad-edge: #8a3a3a; --reply: #303236; --spin: #7a6646; --link: #8ab4f8; --bg: #242526; --on-brown: #1c1a17; --input-bg: #3a3b3c; color-scheme: dark; }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .bar { display: flex; justify-content: flex-end; align-items: center; gap: 8px; padding: 4px 12px; }
  .barnote { font-size: 12px; color: var(--muted); }
  .barnote:empty { display: none; }
  .split { display: inline-flex; border: 1px solid var(--edge); border-radius: 16px; overflow: hidden; background: var(--cream); }
  .split button { all: unset; cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--brown); padding: 4px 11px; line-height: 18px; }
  .split button + button { border-left: 1px solid var(--edge); }
  .split button:hover { background: var(--cream-hover); }
  .split button.running { color: var(--running); }
  .split button.done { color: var(--ok); }
  .split button.error { color: var(--error); }
  .card { position: fixed; top: 64px; right: 12px; width: 400px; max-height: calc(100vh - 80px); overflow: auto;
          z-index: 2147483000; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 10px;
          box-shadow: 0 8px 28px rgba(0,0,0,.25); font-size: 13.5px; line-height: 1.4; }
  /* In iNaturalist's Identify modal (90% of the window, next/close buttons in the
     right margin): stay inside the right column, clear of the ID form below. */
  .card.inmodal { top: calc(5vh + 44px); right: calc(5vw + 12px); width: 380px; max-height: 58vh; }
  .head { position: sticky; top: 0; background: var(--cream); border-bottom: 1px solid var(--head-edge); padding: 8px 10px;
          display: flex; align-items: center; gap: 8px; z-index: 1; }
  .head .title { font-weight: 700; flex: 1; color: var(--brown); }
  .x { all: unset; cursor: pointer; font-size: 18px; padding: 0 6px; color: var(--muted); }
  /* iNaturalist's T (tag people): a letter, not a button. */
  .tag { all: unset; cursor: pointer; font-size: 12px; font-weight: 700; color: var(--muted); opacity: .55; padding: 0 2px; }
  .tag:focus-visible { outline: 1px dotted var(--muted); }
  .tagnote { font-size: 12px; color: var(--muted); }
  .sec { padding: 8px 10px; border-bottom: 1px solid var(--rule); }
  .sec h3 { margin: 0 0 6px; font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted);
            display: flex; align-items: center; gap: 6px; }
  .sec h3 .grow { flex: 1; }
  .muted { color: var(--muted); font-size: 12px; }
  .thumbs { display: flex; gap: 4px; flex-wrap: wrap; margin: 4px 0; }
  .thumbs button { position: relative; border: 0; padding: 0; background: transparent; cursor: pointer; display: flex; }
  .thumbs button:is(:hover, :focus-visible)::after { content: "×"; position: absolute; top: 1px; right: 1px;
    color: #cf1010; background: white; border-radius: 50%; width: 20px; font: bold 20px/20px sans-serif; }
  .thumbs img { width: 44px; height: 44px; object-fit: cover; border-radius: 4px; border: 1px solid var(--thumb-edge); }
  .row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 3px 0; }
  .row .lbl { font-weight: 600; min-width: 40px; }
  button.b { all: unset; cursor: pointer; font-size: 12px; padding: 2px 8px; border: 1px solid var(--border); border-radius: 12px;
             color: var(--text); background: var(--btn); }
  button.b:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
  button.b:hover { background: var(--btn-hover); }
  button.b.primary { background: var(--brown); color: var(--on-brown); border-color: var(--brown); }
  .field { position: relative; display: flex; flex: 1; min-width: 160px; }
  input[type=text] { font-size: 12.5px; padding: 3px 24px 3px 6px; border: 1px solid var(--border); border-radius: 6px;
                     background: var(--input-bg); color: var(--text); flex: 1; min-width: 0; }
  .field .clear { all: unset; cursor: pointer; position: absolute; right: 2px; top: 0; bottom: 0; width: 20px;
                  display: flex; align-items: center; justify-content: center; font-size: 16px; color: var(--muted); }
  .field .clear:hover { color: var(--text); }
  .field .clear:focus-visible { outline: 2px solid var(--link); outline-offset: -2px; border-radius: 6px; }
  /* Nothing to clear. A place still applied keeps its ×, even with its text deleted. */
  .field:not(.applied) input:placeholder-shown + .clear { display: none; }
  .picks { display: flex; flex-direction: column; gap: 3px; margin: 4px 0; }
  .picks button.b { white-space: normal; border-radius: 6px; text-align: left; }
  /* The copy icon left of a name. */
  .cp { all: unset; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px;
        margin-right: 4px; vertical-align: -3px; border-radius: 3px; color: var(--muted); font: bold 12px/16px sans-serif; }
  .cp:hover { color: var(--text); background: var(--btn-hover); }
  .cp:focus-visible { outline: 2px solid var(--link); }
  .cp.ok { color: var(--ok); }
  .cp.failed { color: var(--error); }
  a.tx { color: inherit; text-decoration: none; }
  a.tx:hover, a.tx:focus-visible { color: var(--link); text-decoration: underline; }
  .answer { font-size: 15px; font-weight: 700; margin: 2px 0 6px; }
  .answer i, .name i { font-style: italic; }
  table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
  td { padding: 2px 4px; vertical-align: top; }
  td.p { text-align: right; width: 44px; font-variant-numeric: tabular-nums; }
  td.n { font-style: italic; }
  td.r { width: 64px; }
  td.c { width: 22px; text-align: center; }
  td.c input { margin: 0; vertical-align: -2px; cursor: pointer; accent-color: var(--brown); }
  .fit { border-top: 1px solid var(--rule); margin: 6px 0; padding-top: 5px; }
  .fit .answer { margin: 2px 0; }
  tr.conf td.n { font-weight: 700; }
  .note { color: var(--note); font-size: 11.5px; font-style: normal; }
  .warn { background: var(--warn-bg); border: 1px solid var(--warn-edge); padding: 5px 7px; border-radius: 6px; margin: 4px 0; }
  .bad { background: var(--bad-bg); border: 1px solid var(--bad-edge); padding: 5px 7px; border-radius: 6px; margin: 4px 0; }
  .err { color: var(--error); margin: 4px 0; }
  .prev ~ * { opacity: .5; }
  ul { margin: 4px 0 4px 18px; padding: 0; }
  li { margin: 2px 0; }
  .specs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 6px 0; }
  .spec { font-size: 11px; color: var(--text); text-decoration: none; }
  .spec img { width: 100%; height: 80px; object-fit: cover; border-radius: 4px; display: block; background: var(--rule); }
  .stray { font-size: 11px; margin-top: 3px; }
  .spec span { display: block; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .reply { background: var(--reply); border-radius: 8px; padding: 6px 8px; margin: 6px 0; white-space: pre-wrap; }
  .spin { display: inline-block; width: 12px; height: 12px; border: 2px solid var(--spin); border-top-color: var(--brown);
          border-radius: 50%; animation: s 0.8s linear infinite; vertical-align: -2px; }
  @keyframes s { to { transform: rotate(360deg); } }
  a { color: var(--link); }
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

  function shadowHost(tag, mode = "open") {
    const host = document.createElement(tag);
    const shadow = host.attachShadow({ mode });
    shadow.append(h("style", {}, CSS));
    return { host, shadow };
  }

  function link(href, text) {
    return h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
  }

  // iNaturalist's page for a name. Its /taxa/Genus_species address cuts a name at
  // the first "." and takes nothing odd, so "sp. 'CA01'" and the like get its search;
  // a click on one looks up its own page first (see taxonLink).
  function taxonUrl(name) {
    const n = String(name).trim().replace(/\s+/g, " ");
    return "https://www.inaturalist.org/taxa/" +
      (/^[A-Z][a-z-]+( [a-z-]+){0,2}$/.test(n) ? n.replace(/ /g, "_") : "search?q=" + encodeURIComponent(n));
  }

  // id: its taxon, when known; name is then only what's shown.
  function taxonLink(name, id) {
    const a = link(id ? `https://www.inaturalist.org/taxa/${Number(id)}` : taxonUrl(name), name);
    a.className = "tx";
    a.title = "Open on iNaturalist";
    // A click leaves the focus where it is: with it in the card, Identify's keys would stop working.
    a.addEventListener("mousedown", (e) => { if (e.button === 0) e.preventDefault(); });
    if (!a.href.includes("/taxa/search?")) return a;
    // The background page finds the taxon and opens the tab: this long after the
    // click, one opened from here could be blocked as a popup.
    const open = (e) => {
      if (e.button > 1 || e.shiftKey || e.altKey) return; // the browser's own: the search
      e.preventDefault();
      browser.runtime.sendMessage({ type: "openTaxon", name, behind: e.button === 1 || e.ctrlKey || e.metaKey })
        .catch(() => window.open(a.href, "_blank", "noopener,noreferrer"));
    };
    a.addEventListener("click", open);
    a.addEventListener("auxclick", open);
    return a;
  }

  function copyIcon() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 16 16", width: 12, height: 12, fill: "none", stroke: "currentColor", "stroke-width": 1.5, "aria-hidden": "true" })) svg.setAttribute(k, v);
    for (const d of ["M5.5 5.5h8v8h-8z", "M10.5 5.5v-3h-8v8h3"]) {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    return svg;
  }

  // ------------------------------------------------------------ split button

  function toolLabel(name, t) {
    if (!t || t.status === "idle") return name;
    if (t.status === "running") return `${name} ${t.elapsed != null ? t.elapsed + "s" : "…"}`;
    if (t.status === "done") return `${name} ✓`;
    return `${name} ⚠`;
  }

  // unit: the post element this button sits in, where a highlight for it may be.
  function createBar(st, act, unit) {
    const { host, shadow } = shadowHost("fbv-bar");
    host.style.display = "block";
    // A place highlighted in the post goes with a real click (never one a page
    // script made). A mouse click uses what was highlighted when its own press
    // went down on that button, and the press keeps the page's selection from
    // collapsing; a keyboard press reads the selection as it is.
    let picked = null;
    const press = (tool) => ({
      onmousedown: (e) => {
        if (e.button !== 0) return;
        picked = { tool, text: api.trusted(e) ? act.highlightedText(st, unit) : null };
        e.preventDefault();
      },
      onclick: (e) => {
        stop(e);
        let text = null;
        if (api.trusted(e)) text = e.detail > 0 ? (picked && picked.tool === tool ? picked.text : null) : act.highlightedText(st, unit);
        picked = null;
        act.clickTool(st, tool, text);
      },
    });
    const hint = " · highlight a place in the post first to send it as the place";
    const v = h("button", Object.assign({ title: "Identify with MycoMap Vision" + hint }, press("vision")));
    const c = h("button", Object.assign({ title: "Identify with Codex (reads the post text too)" + hint }, press("codex")));
    // Only on an observation with an ITS barcode.
    const d = h("button", { title: "What this observation's DNA barcode is in MycoMap (looked up on this computer)",
      onclick: (e) => { stop(e); act.clickTool(st, "dna", null); } });
    const split = h("div", { class: "split" }, v, c);
    const note = h("span", { class: "barnote", role: "status" });
    shadow.append(h("div", { class: "bar" }, note, split));
    const bar = {
      host,
      update() {
        const text = (act.barNote && act.barNote(st)) || "";
        if (note.textContent !== text) note.textContent = text;
        v.textContent = toolLabel("Vision", st.vision);
        v.className = st.vision.status;
        c.textContent = toolLabel("Codex", st.codex);
        c.className = st.codex.status;
        if (act.hasDna && act.hasDna(st)) {
          d.textContent = toolLabel("DNA", st.dna);
          d.className = st.dna.status;
          if (!d.isConnected) split.append(d);
        } else {
          d.remove();
        }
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
      const { host, shadow } = shadowHost("fbv-card", "closed");
      this.host = host;
      this.shadow = shadow;
      // Keep Facebook's keyboard shortcuts away from our inputs.
      for (const ev of ["keydown", "keyup", "keypress"]) host.addEventListener(ev, (e) => e.stopPropagation());
      this.box = h("div", { class: "card" });
      this.metaSec = h("div", {});
      this.placeSec = h("div", {});
      this.placeNote = h("div", {}); // highlight lookup and other matches; redrawn without touching the editor
      this.dnaSec = h("div", { class: "sec" });
      this.visionSec = h("div", { class: "sec" });
      this.codexSec = h("div", { class: "sec" });
      this.title = h("span", { class: "title" }, /inaturalist/.test(location.hostname) ? "Vision" : "Facebook Vision");
      this.tagBtn = h("button", { class: "tag", onclick: () => this.tag(), title: "Tag everyone who hasn't proposed your name",
        "aria-label": "Tag everyone who hasn't proposed your name" }, "T");
      this.tagNote = h("span", { class: "tagnote" });
      this.box.append(
        h("div", { class: "head" }, this.tagBtn, this.title, this.tagNote,
          h("button", { class: "b", onclick: () => act.openOptions(), title: "Settings" }, "⚙"),
          h("button", { class: "x", onclick: () => { if (act.closed) act.closed(this.st); this.hide(); }, title: "Close" }, "×")),
        h("div", { class: "sec" }, this.metaSec, this.placeSec), this.dnaSec, this.visionSec, this.codexSec);
      shadow.append(this.box);
    }

    show(st) {
      this.st = st;
      const parent = (this.act.cardParent && this.act.cardParent()) || document.body;
      if (this.host.parentNode !== parent) parent.append(this.host);
      this.box.classList.toggle("inmodal", parent !== document.body);
      this.tagBtn.style.display = this.act.tag && st.info.site === "inat" ? "" : "none";
      if (this.tagSt !== st) this.tagNote.textContent = "";
      syncTheme(this.host.ownerDocument);
      this.render();
    }

    // The T: add @mentions to iNaturalist's comment box; say briefly what happened.
    async tag() {
      const st = this.st;
      if (!st || !this.act.tag) return;
      this.tagSt = st;
      const press = (this.tagPress = (this.tagPress || 0) + 1);
      clearTimeout(this.tagTimer);
      this.tagNote.textContent = "…";
      let note;
      try {
        note = await this.act.tag(st);
      } catch (e) {
        note = (e && e.message) || String(e);
      }
      // Superseded by a later press (null from the page, or a newer press here).
      if (this.st !== st || this.tagSt !== st || press !== this.tagPress || note == null) return;
      this.tagNote.textContent = note;
      this.tagTimer = setTimeout(() => { this.tagNote.textContent = ""; }, 6000);
    }

    hide() {
      this.placePost = null;
      this.host.remove();
      this.st = null;
    }

    isShowing(st) {
      return this.host.isConnected && this.st === st;
    }

    render() {
      this.renderMeta();
      this.renderDna();
      this.renderVision();
      this.renderCodex();
    }

    // The icon left of a name: copies it and, on iNaturalist, puts it in the ID form
    // unless you're writing a comment.
    copyBtn(name, taxon) {
      const st = this.st;
      const title = st.info.site === "inat" ? "Copy this name and put it in the ID form (only copied while you're writing a comment)" : "Copy this name";
      const b = h("button", { class: "cp", type: "button", title, "aria-label": `Copy ${name}` }, copyIcon());
      // The press leaves the focus where it is: leaving iNaturalist's name box empties it.
      b.addEventListener("mousedown", (e) => e.preventDefault());
      let timer;
      b.addEventListener("click", async (e) => {
        stop(e);
        const ok = await this.act.copyName(st, name, taxon);
        clearTimeout(timer);
        b.className = ok ? "cp ok" : "cp failed";
        b.title = ok ? "Copied" : "Couldn't copy";
        b.replaceChildren(ok ? "✓" : "!");
        timer = setTimeout(() => {
          b.className = "cp";
          b.title = title;
          b.replaceChildren(copyIcon());
        }, 1200);
      });
      return b;
    }

    // -------------------------------------------------- photos, place
    renderMeta() {
      const st = this.st, act = this.act;
      const info = st.info;
      const sec = this.metaSec;
      sec.replaceChildren();
      const inat = info.site === "inat";
      if (inat) sec.append(h("div", { class: "muted" }, link(info.url, info.heading)));
      else if (info.groupName) sec.append(h("div", { class: "muted" }, info.groupName));
      const n = info.photos.length;
      const photos = inat ? info.thumbs || info.photos : info.photos;
      sec.append(h("div", { class: "thumbs" }, photos.slice(0, 10).map((src, i) => {
        const img = h("img", { src, alt: "" });
        if (inat || n === 1) return img;
        const remove = (e) => {
          e.preventDefault();
          e.stopPropagation();
          act.editPhotos(st, i);
        };
        return h("button", { title: "Remove photo from identification", "aria-label": `Remove photo ${i + 1} from identification`,
          onclick: remove, oncontextmenu: remove }, img);
      })));
      if (st.originalPhotos) sec.append(h("button", { class: "b", onclick: () => act.editPhotos(st, null) }, "Restore all photos"));
      sec.append(h("div", { class: "muted" },
        st.originalPhotos ? `${n} of ${st.originalPhotos.length} photos selected` :
          `${n} photo${n === 1 ? "" : "s"} in the ${inat ? "observation" : "post"}`,
        info.hiddenCount ? ` (Facebook didn't load ${info.hiddenCount} more; open the post to include them)` : ""));
      const nc = info.comments.length;
      sec.append(h("div", { class: "muted", title: info.text || "" },
        info.text ? `${inat ? "Notes" : "Post text"}: “${info.text.length > 90 ? info.text.slice(0, 90) + "…" : info.text}”` : (inat ? "No notes" : "No post text found"),
        ` · ${nc} comment${nc === 1 ? "" : "s"} read`,
        inat && info.codexExtra ? ` · ${info.codexExtra.current_identifications.length} IDs` : ""));

      // place
      const p = st.place;
      // Leave an in-progress lookup and its focus intact during photo refreshes.
      const placeKey = JSON.stringify(p);
      if (this.placePost !== st || this.displayedPlace !== placeKey) {
        this.placePost = st;
        this.displayedPlace = placeKey;
        this.placeSec.replaceChildren(this.placeEditor(), this.placeNote);
      }
      this.placeNote.replaceChildren(...this.placeNoteParts());
    }

    // The highlight's lookup, or the other matches it found.
    placeNoteParts() {
      const st = this.st;
      const p = st.place;
      const look = st.placeLookup;
      if (look) {
        const q = `“${look.query}”`;
        return [h("div", { class: look.status === "looking" ? "muted" : "err" },
          look.status === "looking" ? [h("span", { class: "spin" }), ` Looking up your highlight ${q}…`]
            : look.status === "notfound" ? `Couldn't find your highlight ${q} on the map, so the place was left as it was.`
              : `Couldn't look up your highlight ${q} (${look.error}), so the place was left as it was.`)];
      }
      if (!p || p.source !== "highlight" || !p.query || p.query === p.label) return [];
      const alts = st.placeAlternatives || [];
      const parts = [h("div", { class: "muted" }, alts.length
        ? `You highlighted “${p.query}”. Not this one? Pick another match, or type a better one above:`
        : `You highlighted “${p.query}”. Wrong match? Type a better one above.`)];
      if (alts.length) {
        const choose = this.placeChoose || ((x) => this.act.setPlace(st, x));
        parts.push(h("div", { class: "picks alts" }, alts.map((x) => h("button", { class: "b", onclick: () => choose(x) }, x.label))));
      }
      return parts;
    }

    placeEditor() {
      const st = this.st, act = this.act;
      const wrap = h("div", {});
      const p = st.place;
      const input = h("input", { type: "text", "aria-label": "Place", value: p ? p.label : "", placeholder: "Place name, or lat, lng" });
      const options = h("div", { hidden: true });
      // The × empties the box, and with it the post's place if it has one.
      const clear = () => {
        if (st.place) {
          act.clearPlace(st); // redraws the editor
        } else {
          input.value = "";
          input.dispatchEvent(new Event("input")); // drops a typed lookup and its matches
          act.cancelLookup(st); // and a highlight's
        }
        this.placeSec.querySelector("input[type=text]").focus();
      };
      const row = h("div", { class: "row" }, h("span", { class: "lbl" }, "Place"), h("span", { class: p ? "field applied" : "field" }, input,
        h("button", { class: "clear", type: "button", title: "Clear", "aria-label": "Clear place", onclick: clear }, "×")));
      if (p) {
        const sources = { group: "group default", typed: "you", saved: "saved", codex: "from Codex", coords: "coordinates", inat: "observation", highlight: "from your highlight" };
        row.append(h("span", { class: "muted" }, `(${sources[p.source] || p.source})`));
        if (p.source === "group" && st.info.groupId) {
          row.append(h("button", { class: "b", onclick: () => act.forgetGroupPlace(st) }, "Stop using for this group"));
        }
      }
      wrap.append(row, options);
      input.addEventListener("focus", () => {
        if (options.hidden) input.select();
        options.hidden = false;
      });
      const cancel = () => wrap.replaceWith(this.placeEditor());
      const groupBox = h("input", { type: "checkbox" });
      const saveBox = h("input", { type: "checkbox" });
      const status = h("div", { class: "muted" });
      const picksEl = h("div", { class: "picks" });
      const choose = (place) => {
        this.placePost = null;
        act.setPlace(st, place, { group: groupBox.checked, save: saveBox.checked });
      };
      this.placeChoose = choose; // other matches for a highlight go through the same boxes
      let lookup = 0;
      input.addEventListener("input", () => {
        lookup++;
        status.textContent = "";
        picksEl.replaceChildren();
      });
      const find = async () => {
        const q = input.value.trim();
        if (!q) return;
        const coords = parseCoords(q);
        if (coords) return choose({ label: `${coords.lat}, ${coords.lng}`, lat: coords.lat, lng: coords.lng, source: "coords" });
        status.textContent = "Looking up…";
        const request = ++lookup;
        const r = await act.geocode(q);
        if (request !== lookup || !wrap.isConnected) return;
        if (!r.ok) {
          status.textContent = r.error;
          return;
        }
        status.textContent = r.results.length ? "Pick one:" : "Nothing found. Try a county, state or country.";
        picksEl.replaceChildren(...r.results.map((x) =>
          h("button", { class: "b", onclick: () => choose({ ...x, source: "typed" }) }, x.label)));
      };
      input.addEventListener("keydown", (e) => {
        if (e.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); find(); }
        if (e.key === "Escape") { e.preventDefault(); cancel(); }
      });
      options.append(h("div", { class: "row" },
        h("button", { class: "b primary", onclick: find }, "Find"),
        h("button", { class: "b", onclick: cancel }, "Cancel")), status, picksEl);
      const saved = act.savedPlaces();
      if (saved.length) {
        options.append(h("div", { class: "muted" }, "Saved places:"),
          h("div", { class: "row" }, saved.map((x) => h("button", { class: "b", onclick: () => choose({ ...x, source: "saved" }) }, shortLabel(x.label)))));
      }
      if (st.info.groupId) {
        options.append(h("label", { class: "row muted" }, groupBox,
          `Use for every post in ${st.info.groupName ? "“" + st.info.groupName + "”" : "this group"}`));
      }
      options.append(h("label", { class: "row muted" }, saveBox, "Add to my saved places"));
      return wrap;
    }

    // -------------------------------------------------- DNA barcode
    renderDna() {
      const st = this.st, act = this.act, t = st.dna;
      const sec = this.dnaSec;
      sec.replaceChildren();
      sec.hidden = !(act.hasDna && act.hasDna(st));
      if (sec.hidden) return;
      sec.append(h("h3", {}, h("span", { class: "grow" }, "DNA barcode (ITS)"),
        t.status === "running" ? h("span", { class: "spin" }) : null,
        t.status === "error" && !t.setup ? h("button", { class: "b", onclick: () => act.runDna(st) }, "Try again") : null));
      if (t.status === "running") sec.append(h("div", { class: "muted" }, t.phase || "Looking it up…"));
      if (t.status === "error") {
        sec.append(h("div", { class: "err" }, t.error));
        if (t.setup) {
          sec.append(h("div", { class: "muted" }, "Downloads MycoMap's validated sequences (about 45 MB) and, the first time, NCBI BLAST+ (about 300 MB). They take about 130 MB on disk."),
            h("button", { class: "b", onclick: () => act.updateDna(st) }, "Download"));
        }
      }
      if (t.status !== "done") return;
      for (const r of t.results) sec.append(this.dnaResult(r, t.results.length > 1));
      const version = t.results[0].version;
      const old = Date.now() - Date.parse(version) > 30 * 86400e3;
      sec.append(h("div", { class: "row muted" }, `MycoMap's validated sequences, ${version}`,
        old ? h("button", { class: "b", onclick: () => act.updateDna(st) }, "Update") : null,
        st.info.blastPage ? link(st.info.blastPage, "BLAST results on MycoMap") : null));
    }

    dnaResult(r, several) {
      const name = (n) => [this.copyBtn(n.name), n.kind === "genus" ? taxonLink(n.name) : h("i", {}, taxonLink(n.name))];
      const specimens = (n) => `${n} specimen${n === 1 ? "" : "s"}`;
      const pct = (x) => `${x === 100 ? 100 : Math.min(99.9, x).toFixed(1)}%`;
      // Each example: its observation, and the very sequence that matched (a specimen can have several).
      const example = (x) => {
        const [, site, id] = /^(inat|mo):(\d+)$/.exec(x.specimen || "") || [];
        const seq = /^MM(\d+)$/.exec(x.mm || "");
        const seqLink = (text) => link(`https://mycomap.org/sequences/${seq[1]}`, text);
        if (!id) return seq ? seqLink(x.mm) : x.mm;
        const obs = link((site === "mo" ? "https://mushroomobserver.org/" : "https://www.inaturalist.org/observations/") + id, site === "mo" ? `MO ${id}` : id);
        return seq ? [obs, " (", seqLink("sequence"), ")"] : obs;
      };
      const examples = (n) => h("div", { class: "muted" }, n.votes > n.examples.length ? "Examples: " : "From: ",
        n.examples.map((x, i) => [i ? ", " : "", example(x)]));
      const list = (names, votes) => h("ul", {}, names.map((n) =>
        h("li", {}, name(n), ` · ${votes ? specimens(n.votes) + ", best " : ""}${pct(n.identity)}`, examples(n))));
      const box = h("div", {});
      if (several) box.append(h("div", { class: "muted" }, `${r.field} (${r.length} bp)`));
      if (r.status === "named") {
        const kinds = { species: "species", provisional: "provisional name", group: "species group", genus: "genus only" };
        box.append(h("div", { class: "answer" }, name(r), ` · ${kinds[r.kind] || r.kind}`),
          h("div", { class: "muted" }, `${r.votes} of ${specimens(r.total)} matching at ${r.floor === 100 ? "100%" : `${r.floor}% or more, best ${pct(r.identity)}`}`));
        if (r.floor < 99.5) box.append(h("div", { class: "warn" }, "Weaker match: nothing settled it at 99.5%, so this could be a close relative."));
        box.append(examples(r));
        // A few specimens under another genus's name are more likely a mislabelled or
        // contaminant sequence than a real alternative: a footnote, not a candidate.
        const genus = (n) => n.name.split(" ")[0];
        const stray = (n) => genus(n) !== genus(r) && n.votes * 5 <= r.votes;
        const rivals = r.others.filter((n) => !stray(n));
        if (rivals.length) box.append(h("div", { class: "muted" }, "Also matching:"), list(rivals, true));
        for (const n of r.others.filter(stray)) {
          box.append(h("div", { class: "muted stray" }, `Probably mislabelled or contaminated: ${specimens(n.votes)} filed as `, name(n), " · ",
            n.examples.map((x, i) => [i ? ", " : "", example(x)])));
        }
      } else if (r.status === "mixed") {
        box.append(h("div", { class: "answer" }, "No single name"),
          h("div", { class: "muted" }, "It matches more than one name at 99% or more, so this barcode can't tell them apart:"), list(r.others, true));
      } else {
        box.append(h("div", { class: "answer" }, "Nothing in MycoMap at 99% or more"));
        if (r.others.length) box.append(h("div", { class: "muted" }, "Closest:"), list(r.others, false));
      }
      if (r.own.length) {
        box.append(h("div", { class: "muted" }, "MycoMap has this observation validated as ", r.own.map((n, i) => [i ? ", " : "", this.copyBtn(n), h("i", {}, taxonLink(n))]), " (not counted above)."));
      }
      return box;
    }

    // -------------------------------------------------- Vision
    renderVision() {
      const st = this.st, act = this.act, t = st.vision;
      const sec = this.visionSec;
      const focused = this.shadow.activeElement; // redrawn while you type a name to add?
      sec.replaceChildren();
      const runLabel = t.status === "idle" ? "Run" : "Run again";
      sec.append(h("h3", {}, h("span", { class: "grow" }, "MycoMap Vision"),
        t.status === "running" ? h("span", { class: "spin" }) :
          h("button", { class: "b", onclick: () => act.runVision(st) }, runLabel)));
      if (t.status === "idle") {
        sec.append(h("div", { class: "muted" }, t.note || "Not run yet."));
        return;
      }
      if (t.status === "running") {
        if (t.waiting) sec.append(h("div", { class: "muted" }, t.waiting));
        if (!t.data) {
          if (!t.waiting) sec.append(h("div", { class: "muted" }, "Asking Vision…"));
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
        ? [this.copyBtn(v.answer.name), h("i", {}, taxonLink(v.answer.name)), ` · ${v.answer.rank} · ${v.answer.pct}%`]
        : "No confident answer"));
      this.fitChecks = new Map();
      const table = (title, rows, rank) => rows.length ? [
        h("div", { class: "muted" }, title),
        h("table", {}, rows.map((r) => h("tr", { class: r.confident ? "conf" : "" },
          h("td", { class: "n" }, this.copyBtn(r.name), taxonLink(r.name), r.note ? h("div", { class: "note" }, r.note) : null),
          h("td", { class: "c" }, this.fitCheck({ name: r.name, rank })),
          h("td", { class: "p" }, r.pct == null ? "" : `${r.pct}%`),
          h("td", { class: "muted r" }, r.refs != null ? `${r.refs} refs` : "")))),
      ] : null;
      sec.append(h("div", {}, table("Species", v.species, "species"), table("Genus", v.genus, "genus"), table("Family", v.family, "family")));
      if (!this.fitBox || this.fitSt !== st) this.newFitBox();
      sec.append(this.fitBox);
      if (focused && this.fitBox.contains(focused)) focused.focus();
      this.renderFit();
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
      if (t.local) sec.append(h("div", { class: "muted" }, "Answered on this computer."));
      else if (t.notLocal) sec.append(h("div", { class: "muted" }, `Answered by vision.mycomap.org. Not on this computer: ${t.notLocal}.`));
      sec.append(h("div", { class: "row" },
        v.speciesUrl ? link(v.speciesUrl, "Species page") : null,
        h("span", { class: "muted", style: "flex:1" }, v.usage),
        h("button", { class: "b", onclick: (e) => act.copy(FBVVision.summaryText(v), e.target) }, "Copy")));
    }

    // -------------------------------------------------- the taxon that fits them all
    // The box right of a name.
    fitCheck(p) {
      const st = this.st;
      const box = h("input", { type: "checkbox", "aria-label": `Include ${p.name}`, title: "Tick the names it could be, to get the finest taxon that includes them all" });
      // Leaves the focus where it is, so Identify's keys go on working.
      box.addEventListener("mousedown", (e) => e.preventDefault());
      box.addEventListener("change", () => this.act.pickName(st, p, box.checked));
      this.fitChecks.set(this.act.pickKey(p), box);
      return box;
    }

    newFitBox() {
      this.fitSt = this.st;
      this.fitOut = h("div", { role: "status" });
      this.fitBox = h("div", { class: "fit" }, this.fitOut, this.fitAdder());
    }

    // The names added, and the answer. Leaves the box you type a name in alone.
    renderFit() {
      const st = this.st, act = this.act, fit = st.fit;
      if (this.fitSt !== st || !this.fitOut) return;
      for (const key of [...this.fitChecks.keys()]) if (this.fitChecks.get(key).closest(".fit")) this.fitChecks.delete(key);
      // Added by you, or ticked in an answer Vision has since replaced.
      const others = [...fit.picks].filter(([key]) => !this.fitChecks.has(key)).map(([, p]) => p);
      const out = this.fitOut;
      out.replaceChildren();
      if (others.length) {
        out.append(h("div", { class: "muted" }, "Also"), h("table", {}, others.map((p) => {
          const id = p.ids && p.ids[p.ids.length - 1]; // one you added: that very taxon
          return h("tr", {},
            h("td", { class: "n" }, this.copyBtn(p.name, id && { id, name: p.name }), taxonLink(p.name, id)),
            h("td", { class: "c" }, this.fitCheck({ name: p.name, rank: p.rank, ids: p.ids })),
            h("td", { class: "muted" }, p.rank));
        })));
      }
      for (const [key, box] of this.fitChecks) box.checked = !!(fit.picks.get(key) || {}).on;
      if (fit.status === "idle") {
        out.append(h("div", { class: "muted" }, "Not sure? Tick the names it could be to get the taxon that includes them all."));
        return;
      }
      if (fit.status === "running") {
        out.append(h("div", { class: "muted" }, h("span", { class: "spin" }), " Finding the taxon that includes them…"));
        return;
      }
      if (fit.status === "error") {
        out.append(h("div", { class: "row" }, h("span", { class: "err" }, fit.error), h("button", { class: "b", onclick: () => act.runFit(st) }, "Try again")));
        return;
      }
      const { taxon: t, missing, asGenus } = fit.data;
      const counted = fit.count - missing.length;
      if (t) {
        const name = taxonLink(t.label, t.id);
        out.append(h("div", { class: "muted" }, counted === 1 ? "Ticked:" : `Includes ${counted === 2 ? "both" : `all ${counted}`}:`),
          h("div", { class: "answer" }, this.copyBtn(t.label, t), t.level <= 20 ? h("i", {}, name) : name,
            t.label === t.name && t.rank !== "stateofmatter" ? ` · ${t.rank}` : ""));
      } else if (counted) {
        out.append(h("div", { class: "err" }, "iNaturalist has no taxon that includes them all."));
      }
      for (const g of asGenus) out.append(h("div", { class: "note" }, `iNaturalist doesn't have ${g.name}, so it counts as ${g.genus}.`));
      if (missing.length) out.append(h("div", { class: "note" }, `Not counted, because iNaturalist doesn't have ${missing.length === 1 ? "it" : "them"}: ${missing.join(", ")}.`));
    }

    // "+ Add a name": type one Vision didn't list, and pick it from iNaturalist's matches.
    fitAdder() {
      const st = this.st, act = this.act;
      const wrap = h("div", {});
      const input = h("input", { type: "text", "aria-label": "Name to add", placeholder: "Name to add (Enter takes the first match)" });
      const status = h("div", { class: "muted" });
      const list = h("div", { class: "picks" });
      const closed = h("button", { class: "b", title: "Add a name Vision didn't list" }, "+ Add a name");
      let asked = 0, timer, found = null, enter = false;
      const reset = () => {
        asked++;
        clearTimeout(timer);
        found = null;
        enter = false;
        status.textContent = "";
        list.replaceChildren();
      };
      const close = () => {
        reset();
        input.value = "";
        input.blur(); // so Identify's keys work again
        wrap.replaceChildren(closed);
      };
      const pick = (t) => {
        close();
        const row = { name: t.name, rank: t.rank };
        // One Vision listed too: just tick it.
        act.pickName(st, this.fitChecks.has(act.pickKey(row)) ? { ...row, rowIds: t.ids } : { ...row, ids: t.ids, typed: true }, true);
      };
      const look = async () => {
        const n = ++asked;
        const r = await act.suggestTaxa(input.value.trim());
        if (n !== asked) return;
        found = r.ok ? r.results : null;
        status.textContent = r.ok ? (found.length ? "" : "iNaturalist has no such name.") : r.error;
        if (!found) return;
        if (enter && found.length) return pick(found[0]);
        list.replaceChildren(...found.map((t) => h("button", { class: "b", onmousedown: (e) => e.preventDefault(), onclick: () => pick(t) },
          h("i", {}, t.name), ` · ${t.rank}`, t.common ? ` · ${t.common}` : "")));
      };
      input.addEventListener("input", () => {
        reset();
        if (input.value.trim().length < 2) return;
        status.textContent = "Looking up…";
        timer = setTimeout(look, 300);
      });
      input.addEventListener("keydown", (e) => {
        if (e.isComposing) return;
        if (e.key === "Escape") { e.preventDefault(); close(); }
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (found && found.length) pick(found[0]);
        else enter = true; // the first one, once they're in
      });
      closed.addEventListener("mousedown", (e) => e.preventDefault());
      closed.addEventListener("click", () => {
        wrap.replaceChildren(h("div", { class: "row" }, h("span", { class: "field applied" }, input,
          h("button", { class: "clear", type: "button", title: "Cancel", "aria-label": "Cancel adding a name", onclick: close }, "×"))), status, list);
        input.focus();
      });
      wrap.append(closed);
      return wrap;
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
        ? [this.copyBtn(d.name), h("i", {}, taxonLink(d.name)), d.rank ? ` · ${d.rank}` : "", d.common_name ? ` · ${d.common_name}` : ""]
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

  // ------------------------------------------------------------ dark pages

  // "r, g, b[, a]" from a computed color; null for transparent or unparsable.
  function rgba(color) {
    const m = /rgba?\(([^)]+)\)/.exec(color || "");
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return a < 0.5 ? null : [r, g, b];
  }

  // Is the page dark behind `el`? Reads the first real background color up the
  // tree, so it works for the site's own dark mode and for extensions that
  // restyle the page (Dark Reader also marks <html>).
  function isDarkBehind(el) {
    const doc = el.ownerDocument || document;
    const html = doc.documentElement;
    if (html.getAttribute("data-darkreader-scheme") === "dark") return true;
    const view = doc.defaultView;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = rgba(view.getComputedStyle(n).backgroundColor);
      if (c) return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255 < 0.45;
    }
    return false;
  }

  // Match every button and card in the page to what's behind it. Cheap; the
  // site scripts call it on each scan, so switching dark mode on or off follows.
  function syncTheme(doc) {
    doc = doc || document;
    for (const host of doc.querySelectorAll("fbv-bar, fbv-card")) {
      const parent = host.parentElement;
      if (!parent) continue;
      // In iNaturalist's modal the card's parent is the see-through modal root;
      // the dialog's content box is what it sits on.
      const behind = (host.nodeName === "FBV-CARD" && parent.querySelector(".modal-content")) || parent;
      host.classList.toggle("fbv-dark", isDarkBehind(behind));
    }
  }

  // Only an event the browser made (a real press) may send what you highlighted.
  // Tests replace this, since their events are never trusted.
  const api = { createBar, Card, parseCoords, shortLabel, syncTheme, isDarkBehind, trusted: (e) => e.isTrusted };
  root.FBVUi = api;
})(window);
