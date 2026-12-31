// Pure helpers: a MycoMap Vision v1 answer -> what the card shows, and HTTP
// errors -> plain messages. Used by the content script, the background page and tests.
(function (root) {
  "use strict";

  const pct = (c) => (typeof c === "number" ? Math.round(c * 100) : null);

  function rankRows(list, n) {
    return (Array.isArray(list) ? list : []).slice(0, n).map((r) => ({
      name: r.name,
      pct: pct(r.confidence),
      confident: !!r.confident,
      refs: r.reference_records,
      note: (r.place && r.place.note) || "",
    }));
  }

  function verdictOf(gate) {
    if (!gate || !gate.verdict || gate.verdict === "fungus") return null;
    const text = gate.message || (gate.verdict === "not_fungus"
      ? "Vision doesn't think these photos show a fungus."
      : "Vision isn't sure these photos show a fungus.");
    return { level: gate.verdict === "not_fungus" ? "bad" : "warn", text };
  }

  function contextLine(ctx) {
    if (!ctx) return "";
    const parts = [];
    if (ctx.latitude != null && ctx.longitude != null) {
      parts.push(`place ${ctx.latitude}, ${ctx.longitude}${ctx.place_from ? ` (${ctx.place_from})` : ""}`);
    } else parts.push("no place");
    if (ctx.observed_on) parts.push(`date ${ctx.observed_on}${ctx.date_from ? ` (${ctx.date_from})` : ""}`);
    else parts.push("no date");
    return "Used: " + parts.join(" · ");
  }

  function usageLine(u) {
    if (!u) return "";
    return u.limit ? `${u.used} of ${u.limit} used this month` : `${u.used} used this month`;
  }

  function view(data) {
    const ranks = (data && data.ranks) || {};
    const hints = [];
    if (data && data.photo_request && data.photo_request.text) hints.push(data.photo_request.text);
    for (const h of (data && data.hints) || []) if (!hints.includes(h)) hints.push(h);
    return {
      verdict: verdictOf(data && data.gate),
      answer: data && data.answer ? { rank: data.answer.rank, name: data.answer.name, pct: pct(data.answer.confidence) } : null,
      species: rankRows(ranks.species, 5),
      genus: rankRows(ranks.genus, 3),
      family: rankRows(ranks.family, 2),
      hints,
      specimens: ((data && data.specimens) || []).slice(0, 6).map((s) => ({
        name: s.name,
        similarity: s.similarity,
        photoUrl: s.photo_url || "",
        owner: s.photo_owner || "",
        recordUrl: s.record_url || "",
        source: s.source || "",
      })),
      speciesUrl: (data && data.species_url) || "",
      context: contextLine(data && data.context_used),
      usage: usageLine(data && data.usage),
    };
  }

  function summaryText(v) {
    const lines = [];
    if (v.answer) lines.push(`MycoMap Vision: ${v.answer.name} (${v.answer.rank}, ${v.answer.pct}%)`);
    else lines.push("MycoMap Vision: no confident answer");
    const sp = v.species.slice(0, 3).map((s) => `${s.name} ${s.pct}%`).join(", ");
    if (sp) lines.push(`Top species: ${sp}`);
    if (v.genus[0]) lines.push(`Genus: ${v.genus[0].name} ${v.genus[0].pct}%`);
    return lines.join("\n");
  }

  // Why a find must be asked at vision.mycomap.org and not of a Vision on this computer:
  // it has DNA data, or it may be going to be sequenced (see README). "" when nothing
  // says so. info.routeText: more to look through than the card or Codex gets (all the
  // comments, where links go). For iNaturalist the local server checks the observation itself as well.
  const DNA_WORDS = /\bDNA\b|barcod|\b(?:re)?sequenc|genbank|accession|voucher|mycomap|mycoblitz|fundis/i;
  const DNA_REGIONS = /\b(?:ITS\d?|LSU)\b/; // capitals only: "its" is a word
  const RECORD_LINK = /inaturalist\.[a-z.]+\/observations|mushroomobserver\.org/i;
  function notLocal(info) {
    if (info.barcodes && info.barcodes.length) return "it has a DNA barcode";
    const text = [info.text, ...(info.comments || []), ...(info.routeText || [])].filter(Boolean).join("\n");
    const word = DNA_WORDS.exec(text) || DNA_REGIONS.exec(text);
    if (word) return `its text, comments or links mention "${word[0]}", so it may be sequenced`;
    if (info.site !== "inat" && RECORD_LINK.test(text)) return "it links to an observation, which may be sequenced";
    return "";
  }

  function errorMessage(status, body, retryAfterHeader) {
    const code = (body && body.code) || "";
    const detail = (body && body.detail) || "";
    let retry = body && Number(body.retry_after_seconds);
    if (!retry) retry = Number(retryAfterHeader) || 0;
    let msg;
    if (status === 403 && code === "key_inactive") msg = "This MycoMap Vision key is pending approval, disabled, or revoked.";
    else if (status === 401) msg = "MycoMap Vision rejected the key. Check it in the extension's settings.";
    else if (status === 429 && code === "quota_exceeded") msg = "Your MycoMap Vision monthly allowance is used up.";
    else if (status === 429 || status === 503) msg = detail || "MycoMap Vision is busy. Try again shortly.";
    else if (status === 413) msg = "The photos are too large for MycoMap Vision.";
    else if (status === 415) msg = "MycoMap Vision can't read these images.";
    else msg = detail || `MycoMap Vision refused the request (HTTP ${status}).`;
    if (retry > 0) msg += ` Try again in about ${retry} seconds.`;
    return msg;
  }

  const api = { view, summaryText, notLocal, errorMessage, contextLine, usageLine };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FBVVision = api;
})(typeof window !== "undefined" ? window : globalThis);
