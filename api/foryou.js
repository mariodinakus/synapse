// A personal weekly newsletter: the newest papers on the reader's own topics, picked and explained by Gemini.
// GET /api/foryou?k=topic1|topic2|...&lang=el|en   (topics in English, at most 5; cached 12h per topic set)
const { gemini, getJSON, abstractOf, clip, listOf, idxOf } = require("./_gemini");
const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const bad = (...xs) => /[\u0400-\u04ff\u0590-\u06ff\u3040-\u9fff]|[\u0370-\u03ff\u1f00-\u1fff][a-z\u00c0-\u024f]|[a-z\u00c0-\u024f][\u0370-\u03ff\u1f00-\u1fff]/i.test(xs.join(" "));
// in Greek mode a sentence with no Greek letters was left untranslated
const notL = (L, s) => L === "Greek" && !/[\u0370-\u03ff]/.test(s || "");
const SEL = "&select=id,doi,display_name,abstract_inverted_index,primary_location,publication_date,cited_by_count,type&mailto=synapse@example.com";

const mem = new Map();
module.exports = async (req, res) => {
  const lang = req.query?.lang === "en" ? "en" : "el", L = lang === "el" ? "Greek" : "English";
  const ks = [...new Set(String(req.query?.k || "").split("|").map(x => clip(x, 60).replace(/["()]/g, "").toLowerCase()).filter(Boolean))].slice(0, 5).sort();
  if (!ks.length) return res.status(400).json({ error: "missing" });
  const key = process.env.GEMINI_API_KEY;
  if (!key) { res.setHeader("Cache-Control", "no-store"); return res.status(503).json({ error: "no-key" }); }
  const ck = ks.join("|") + "|" + lang + "|" + day(0);
  try {
    let body = mem.get(ck);
    if (!body) {
      const lists = await Promise.all(ks.map(k => getJSON(`https://api.openalex.org/works?search=${encodeURIComponent(k)}&filter=from_publication_date:${day(8)},to_publication_date:${day(0)},has_abstract:true,type:article|review|preprint&per_page=12${SEL}`, 12000)
        .then(j => (j.results || []).map(w => ({ k, title: w.display_name || "", abstract: abstractOf(w.abstract_inverted_index), url: w.doi || w.id, venue: w.primary_location?.source?.display_name || "", date: w.publication_date, preprint: w.type === "preprint" }))).catch(() => [])));
      const seen = new Set(), ps = lists.flat().filter(x => x.title && x.abstract.length > 200 && !seen.has(x.url) && seen.add(x.url)).slice(0, 45);
      if (!ps.length) { body = { intro: "", items: [], topics: ks }; }
      else {
        const g = await gemini(`You write a short personal science newsletter, in ${L}, for a curious reader who follows these topics: ${ks.join(", ")}.
These are this week's new papers on them:

${ps.map((x, i) => `#${i} [topic: ${x.k}; ${x.venue || "?"}${x.preprint ? ", preprint" : ""}]\nTitle: ${x.title}\nAbstract: ${clip(x.abstract, 700)}`).join("\n\n")}

Pick the 6-8 most interesting and important (real findings over minor ones; cover several topics). For each: a plain headline (max 10 words) and 1-2 sentences on what was found and why the reader should care. Use only what the abstracts say.
Reply as JSON: {"intro":"1-2 friendly sentences on the week in their topics","items":[{"i":0,"headline":"","why":""}]}`, key, { budget: 40000, maxTokens: 3000 });
        const used = new Set();
        body = {
          intro: bad(g.intro || "") ? "" : clip(g.intro, 400), topics: ks,
          items: listOf(g, "items").map((x, n) => ({ x, i: idxOf(x, n) })).filter(({ x, i }) => ps[i] && x.headline && !bad(x.headline, x.why || "") && !notL(L, x.headline) && !used.has(i) && used.add(i)).slice(0, 8)
            .map(({ x, i }) => ({ title: ps[i].title, url: ps[i].url, venue: ps[i].venue, date: ps[i].date, preprint: ps[i].preprint, topic: ps[i].k, headline: clip(x.headline, 140), why: clip(x.why, 400) })),
        };
      }
      if (mem.size > 200) mem.clear();
      mem.set(ck, body);
      console.log("foryou", ks.join("|"), lang, ps.length, "->", body.items.length);
    }
    res.setHeader("Cache-Control", "s-maxage=43200, stale-while-revalidate=3600");
    res.status(200).json(body);
  } catch (e) {
    console.log("foryou error", String(e));
    res.setHeader("Cache-Control", "no-store");
    res.status(e.status === 429 ? 503 : 502).json({ error: String(e.message || e) });
  }
};
