// Briefs written by Gemini: the most important papers of a day, a month or a year, in plain words.
// GET ?p=day|month|year&d=YYYY-MM-DD|YYYY-MM|YYYY&oa=<OpenAlex field ids, "17" or "20|14|18", empty = all>&lang=el|en
// Candidates come from OpenAlex (for a day: the leading journals first; for a month or a year: the most
// cited papers of the period), Gemini picks the ones that matter and explains them. One answer per
// period, field and language, cached at the edge for everyone.
const { gemini, getJSON, abstractOf, clip, listOf, idxOf } = require("./_gemini");

// leading general and field journals (ISSN), used to find the day's most important papers before anyone has cited them
const TOP = ["0028-0836", "1476-4687", "0036-8075", "1095-9203", "0092-8674", "0140-6736", "0028-4793", "0027-8424", "1078-8956", "2041-1723", "2375-2548", "0098-7484", "0959-8138",
  "1745-2473", "1758-678X", "2397-3366", "1061-4036", "1097-6256", "0031-9007", "2397-3374", "0896-6273", "1470-2045", "1087-0156", "1748-3387", "1476-1122", "1755-4330", "2058-7546", "1752-0894", "2520-1158", "2522-5839", "0002-8282", "0033-5533", "0022-3808", "0012-9682", "1474-547X", "1931-3128", "2468-2667"];
const iso = d => d.toISOString().slice(0, 10);
const english = x => (x.match(/\b(the|and|of|to|in|is|was|with|for|that|we)\b/gi) || []).length / Math.max(1, x.split(/\s+/).length) > .07;

function range(p, d) {
  const today = iso(new Date());
  if (p === "year") { const y = /^\d{4}$/.test(d) ? +d : new Date().getUTCFullYear(); return { from: `${y}-01-01`, to: [`${y}-12-31`, today].sort()[0], label: String(y), done: `${y}-12-31` < today }; }
  if (p === "month") { const m = /^\d{4}-\d{2}$/.test(d) ? d : today.slice(0, 7), last = iso(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0))); return { from: m + "-01", to: [last, today].sort()[0], label: m, done: last < today }; }
  const x = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : today; // a day: the papers published that day and the two before
  return { from: iso(new Date(new Date(x + "T00:00:00Z") - 2 * 864e5)), to: x, label: x, done: x < iso(new Date(Date.now() - 3 * 864e5)) };
}

async function candidates(p, r, oa) {
  const sel = "&select=id,doi,display_name,abstract_inverted_index,primary_location,publication_date,cited_by_count,authorships,primary_topic,type&mailto=synapse@example.com";
  const base = `https://api.openalex.org/works?filter=from_publication_date:${r.from},to_publication_date:${r.to},has_abstract:true,type:article|review|preprint${oa ? ",primary_topic.field.id:" + oa.split("|").map(x => "fields/" + x).join("|") : ""}`;
  const urls = p === "day" ? [base + ",primary_location.source.issn:" + TOP.join("|") + "&sort=cited_by_count:desc&per_page=40" + sel, base + "&sort=cited_by_count:desc&per_page=40" + sel]
    : [base + "&sort=cited_by_count:desc&per_page=" + (p === "year" ? 60 : 45) + sel];
  const seen = new Set(), out = [];
  for (const u of urls) {
    let j; try { j = await getJSON(u, 15000); } catch (e) { console.log("digest openalex", String(e)); continue; }
    for (const w of j.results || []) {
      const abstract = abstractOf(w.abstract_inverted_index), title = w.display_name || "";
      if (seen.has(w.id) || !title || abstract.length < 300 || !english(title + " " + abstract) || /^(correction|erratum|retraction|editorial|reply|comment)/i.test(title)) continue;
      seen.add(w.id);
      out.push({ title, abstract, url: w.doi || w.id, venue: w.primary_location?.source?.display_name || "", date: w.publication_date, cites: w.cited_by_count || 0, authors: (w.authorships || []).slice(0, 3).map(a => a.author.display_name), topic: w.primary_topic?.field?.display_name || "", preprint: w.type === "preprint" });
    }
    if (out.length >= 25) break;
  }
  return out.slice(0, p === "year" ? 45 : 35);
}

function prompt(ps, p, n, lang, field) {
  const L = lang === "el" ? "Greek" : "English", per = { day: "these days", month: "this month", year: "this year" }[p];
  return `You write a science brief for curious non-experts, in ${L}. Below are ${field ? field + " " : ""}papers published ${per} (with how often each is already cited).\n\n${ps.map((x, i) => `#${i} [${x.venue}; cited ${x.cites}]\nTitle: ${x.title}\nAbstract: ${clip(x.abstract, 1100)}`).join("\n\n")}\n\nPick the ${n} most important for the public: real discoveries, big or surprising results, things that change medicine, technology, our view of the world, or daily life. Prefer solid, clear findings over narrow technical work; skip papers a non-expert can't follow. Order them from most to least important. Use only what each abstract says; never invent numbers.\nReply as JSON: {"overview":"2-3 plain sentences in ${L}: the big picture of ${per} in ${field || "science"}, based on these papers","items":[{"i":0,"headline":"plain ${L} headline, max 12 words","simple":"1-2 short sentences: what they did and found","why":"1 sentence: why it matters"}, ...]}`;
}

const mem = new Map();
module.exports = async (req, res) => {
  const lang = req.query?.lang === "en" ? "en" : "el", p = ["day", "month", "year"].includes(req.query?.p) ? req.query.p : "day";
  const oa = /^[\d|]{1,40}$/.test(req.query?.oa || "") ? req.query.oa : "", fname = clip(req.query?.fn, 40);
  const r = range(p, req.query?.d || ""), k = [p, r.label, oa, lang].join("|");
  try {
    let body = mem.get(k);
    if (!body) {
      const ps = await candidates(p, r, oa);
      let items = [], overview = "", ai = false;
      if (ps.length >= 3 && process.env.GEMINI_API_KEY) {
        const n = Math.min(ps.length, oa ? (p === "year" ? 7 : p === "month" ? 5 : 4) : (p === "year" ? 10 : p === "month" ? 8 : 6));
        try {
          const g = await gemini(prompt(ps, p, n, lang, fname), process.env.GEMINI_API_KEY, { budget: 40000, full: true, maxTokens: 6144 });
          const used = new Set();
          items = listOf(g, "items", "papers").map((x, j) => ({ x, i: idxOf(x, j) })).filter(({ x, i }) => ps[i] && !used.has(i) && used.add(i) && x.headline && x.simple && !/[\u0400-\u04ff\u0590-\u06ff\u3040-\u9fff]/.test(x.headline + x.simple) && !(lang === "el" && /[Ͱ-Ͽ][a-z]|[a-z][Ͱ-Ͽ]/i.test(x.headline + " " + x.simple + " " + (x.why || ""))))
            .slice(0, n).map(({ x, i }) => { const q = ps[i]; return { headline: clip(x.headline, 160), simple: clip(x.simple, 500), why: clip(x.why, 300), title: q.title, url: q.url, venue: q.venue, date: q.date, cites: q.cites, authors: q.authors, topic: q.topic, preprint: q.preprint }; });
          overview = clip(g.overview, 700); ai = items.length >= 2;
        } catch (e) { console.log("digest ai", String(e)); }
      }
      body = { p, label: r.label, from: r.from, to: r.to, ai, overview, items, n: ps.length };
      if (ai) { if (mem.size > 150) mem.clear(); mem.set(k, body); }
      console.log("digest", k, ps.length, "candidates", items.length, "items");
    }
    if (req.query?.script && body.ai) {
      const sk = k + "|script";
      let sc = mem.get(sk);
      if (!sc) {
        const L = lang === "el" ? "Greek" : "English", per = { day: "today's", month: "this month's", year: "this year's" }[p];
        const g = await gemini(`Write ${per} SYNAPSE science podcast in ${L}: one friendly host talking to listeners on their way to work or school, about 3 minutes (380-450 words). Start with a short hello and what's coming, then tell each story in plain words with a smooth link to the next, and end with a short goodbye. Spoken language only: no markdown, no lists, no URLs, no emoji, short sentences; write numbers as words people say. Only use these facts:\n\n${body.overview}\n\n${body.items.map((x, i) => `${i + 1}. ${x.headline}. ${x.simple} ${x.why || ""} (${x.venue})`).join("\n")}\n\nReply as JSON: {"script":"..."}`, process.env.GEMINI_API_KEY, { budget: 35000, full: true, maxTokens: 3072 });
        sc = clip(g.script, 6000);
        if (sc) mem.set(sk, sc);
      }
      body = { ...body, script: sc || "" };
    }
    res.setHeader("Cache-Control", !body.ai ? "s-maxage=900" : r.done ? "s-maxage=2592000, stale-while-revalidate=86400" : p === "day" ? "s-maxage=21600, stale-while-revalidate=3600" : "s-maxage=43200, stale-while-revalidate=3600");
    res.status(200).json(body);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    res.status(502).json({ error: String(e.message || e) });
  }
};
