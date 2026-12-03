// Quiz "Real or fake finding?": real recent papers; Gemini writes each paper's true finding in plain
// words and a believable false twist, and the server shows one of the two. Up to 20 rounds of 10
// questions a day (?r=0..19), each round one Gemini call per language, cached at the edge for everyone.
// Without AI it falls back to "Which science is this paper from?".
const { gemini, getJSON, abstractOf, clip, listOf, idxOf } = require("./_gemini");

// OpenAlex fields that make good questions for non-experts, with their names
const FIELDS = {
  27: ["Medicine", "Ιατρική"], 13: ["Biology & genetics", "Βιολογία & γενετική"], 28: ["Neuroscience", "Νευροεπιστήμες"], 32: ["Psychology", "Ψυχολογία"],
  19: ["Earth & planets", "Γη & πλανήτες"], 31: ["Physics & astronomy", "Φυσική & αστρονομία"], 23: ["Environment", "Περιβάλλον"], 11: ["Agriculture & life sciences", "Γεωργία & επιστήμες ζωής"],
  24: ["Immunology & microbes", "Ανοσολογία & μικρόβια"], 17: ["Computer science", "Πληροφορική"], 20: ["Economics", "Οικονομικά"], 33: ["Social sciences", "Κοινωνικές επιστήμες"], 16: ["Chemistry", "Χημεία"],
};
const QF = [27, 13, 28, 32, 19, 31, 23, 24, 33, 20];
// OpenAlex's language tag is not always right: keep only text that reads as English
const english = x => { const w = x.split(/\s+/), sw = (x.match(/\b(the|and|of|to|in|is|was|were|with|for|that|this|we|are|on|by|from)\b/gi) || []).length;
  return (x.match(/[A-Za-z]/g) || []).length / Math.max(1, (x.match(/\p{L}/gu) || []).length) > .97 && sw / w.length > .08 && !/[àâçéèêëîïôûùüÿœ]{1}.*[àâçéèêëîïôûùüÿœ]/i.test(x.slice(0, 300)); };
// a usable quiz sentence: complete, long enough, and in the right alphabet (no stray Cyrillic/Hebrew letters)
const good = (x, lang) => { x = String(x || "").trim(); return x.length >= 35 && /[.!;·…»")]$/.test(x) && !/[\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff]/.test(x) && (lang !== "el" || /[\u0370-\u03ff]/.test(x)); };
const iso = d => d.toISOString().slice(0, 10);
// small seeded random numbers, so everyone gets the same quiz on the same day
const rng = s => () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };

function prompt(ps, lang) {
  const L = lang === "el" ? "Greek" : "English";
  return `Make a "real or fake finding?" science quiz for curious non-experts, in ${L}.\n\n${ps.map((p, i) => `#${i}\nTitle: ${p.title}\nAbstract: ${clip(p.abstract, 1500)}`).join("\n\n")}\n\nPick the 10 papers whose main result a teenager can understand. For each one write:\n- "true_statement": what the paper ACTUALLY found, one plain sentence (max 28 words), no jargon, faithful to the abstract.\n- "false_statement": a believable but WRONG version in the same style and length (flip the direction of the effect, change who or what was studied, or exaggerate it). It must contradict the abstract.\n- "explain": one short sentence saying what the study really found and how. It must agree with true_statement.\nDouble-check that true_statement is the one the abstract supports.\nReply as JSON: {"qs":[{"i":0,"true_statement":"...","false_statement":"...","explain":"..."}, ...]}`;
}

// second, independent check: does each statement agree with its abstract? Drops questions where the model mixed them up
function checkPrompt(items) {
  return `For each item, read the abstract and decide whether the statement is SUPPORTED by the abstract or CONTRADICTED / not supported by it. Statements may be in Greek.\n\n${items.map((x, k) => `#${k}\nAbstract: ${clip(x.abstract, 1100)}\nStatement: ${x.s}`).join("\n\n")}\n\nReply as JSON: {"v":[{"k":0,"supported":true}, ...]} with one entry per item.`;
}

// titles in other languages that OpenAlex marks as English
const foreignTitle = x => /\b(dan|dalam|pada|yang|untuk|terhadap|dengan|de la|del|los|las|para|com|uma|não|des|une|und|der|die|dei|della)\b/i.test(x);

const mem = new Map();
module.exports = async (req, res) => {
  const lang = req.query?.lang === "en" ? "en" : "el";
  const now = new Date(), today = iso(now), d = /^\d{4}-\d{2}-\d{2}$/.test(req.query?.d || "") && Math.abs(new Date(req.query.d + "T12:00:00Z") - now) < 2 * 864e5 ? req.query.d : today;
  const r = Math.min(19, Math.max(0, parseInt(req.query?.r, 10) || 0)), k = d + lang + r;
  try {
    let body = mem.get(k);
    if (!body) {
      const seed = +d.replace(/-/g, "") * 100 + r, R = rng(seed), end = new Date(new Date(d + "T00:00:00Z") - 864e5), start = new Date(+end - 30 * 864e5);
      const j = await getJSON(`https://api.openalex.org/works?filter=from_publication_date:${iso(start)},to_publication_date:${iso(end)},has_abstract:true,type:article,language:en,primary_topic.field.id:${QF.map(x => "fields/" + x).join("|")}&sample=50&seed=${seed}&per_page=50&select=id,doi,display_name,abstract_inverted_index,primary_location,publication_date,primary_topic&mailto=synapse@example.com`);
      const ps = (j.results || []).map(w => ({ title: w.display_name, abstract: abstractOf(w.abstract_inverted_index), url: w.doi || w.id, venue: w.primary_location?.source?.display_name || "", date: w.publication_date, field: +String(w.primary_topic?.field?.id || "").split("/").pop() }))
        .filter(p => p.title && p.venue && !foreignTitle(p.title) && !/zenodo|figshare|ssrn|preprints\.org|researchgate|rg\.2\./i.test(p.venue + " " + p.url) && english(p.title + " " + p.abstract) && p.title !== p.title.toUpperCase() && p.abstract.length > 500 && p.abstract.length < 4000 && p.title.length < 220 && FIELDS[p.field]).slice(0, 18);
      let qs = [], ai = false;
      if (ps.length && process.env.GEMINI_API_KEY) {
        try {
          const g = await gemini(prompt(ps, lang), process.env.GEMINI_API_KEY, { budget: 35000, full: true, maxTokens: 8192 });
          const pick = (q, ...k) => k.map(x => q[x]).find(Boolean);
          let cand = listOf(g, "qs", "questions", "items").map((q, n) => ({ i: idxOf(q, n), real: pick(q, "true_statement", "real", "true"), fake: pick(q, "false_statement", "fake", "false"), explain: q.explain }))
            .filter(q => ps[q.i] && good(q.real, lang) && good(q.fake, lang) && (!q.explain || good(q.explain, lang)));
          // verify: the true statement must be supported and the false one contradicted
          const items = cand.flatMap(q => [{ abstract: ps[q.i].abstract, s: q.real }, { abstract: ps[q.i].abstract, s: q.fake }]);
          const v = listOf(await gemini(checkPrompt(items), process.env.GEMINI_API_KEY, { budget: 20000, maxTokens: 2048 }), "v", "items", "results");
          const ok = {}; v.forEach((x, n) => { ok[idxOf({ i: x.k ?? x.i }, n)] = x.supported === true || x.supported === "true"; });
          const before = cand.length; cand = cand.filter((q, n) => ok[2 * n] === true && ok[2 * n + 1] === false);
          console.log("quiz check", before, "->", cand.length);
          qs = cand.slice(0, 10).map(q => { const p = ps[q.i], truth = R() < .5;
            return { type: "tf", claim: clip(truth ? q.real : q.fake, 300), truth, real: clip(q.real, 300), explain: clip(q.explain, 300), title: p.title, url: p.url, venue: p.venue, date: p.date }; });
          ai = qs.length >= 3;
          if (!ai) console.log("quiz ai: unusable answer", JSON.stringify(g).slice(0, 400));
        } catch (e) { console.log("quiz ai", String(e)); }
      }
      if (!ai) qs = ps.slice(0, 10).map(p => { const other = QF.filter(f => f !== p.field).sort(() => R() - .5).slice(0, 3), opts = [p.field, ...other].sort(() => R() - .5);
        return { type: "field", claim: p.title, options: opts.map(f => FIELDS[f][lang === "el" ? 1 : 0]), answer: opts.indexOf(p.field), title: p.title, url: p.url, venue: p.venue, date: p.date }; });
      body = { date: d, round: r, last: r >= 19, ai, qs };
      if (ai) { if (mem.size > 20) mem.clear(); mem.set(k, body); }
    }
    res.setHeader("Cache-Control", body.ai ? "s-maxage=86400, stale-while-revalidate=3600" : "s-maxage=1800");
    res.status(200).json(body);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    res.status(502).json({ error: String(e.message || e) });
  }
};
