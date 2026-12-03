// "Ask the AI" from the search box: the reader writes what they want in plain words (any language),
// Gemini turns it into a paper search (English keywords + time window), a short answer, or, for Nobel
// questions, a list of possible candidates per field with a rough chance. Candidates are then checked
// against open data: OpenAlex (h-index, citations) and the Nobel Prize API (drop people who already won).
// GET so the same question is answered once and cached at the edge.
const { gemini, getJSON, clip, listOf } = require("./_gemini");

const NOBEL_KEYS = ["physics", "chemistry", "medicine", "economics", "literature", "peace"];
const NOBEL_API = { physics: "phy", chemistry: "che", medicine: "med", economics: "eco", literature: "lit", peace: "pea" };

function prompt(q, lang) {
  const L = lang === "el" ? "Greek" : "English";
  return `You are the search assistant of SYNAPSE, an app that shows new scientific papers to curious non-experts. The reader wrote (in any language):\n"""${q}"""\n\nDecide what they want:\n- "search": papers / research / news on a topic.\n- "nobel": Nobel prize candidates, favourites or chances.\n- "answer": a general science question that needs a short explanation (also give a search for related papers).\n\nReply as JSON:\n{"kind":"search|nobel|answer",\n "title":"short heading in ${L}, max 8 words",\n "answer":"in ${L}, plain words. search: 1 sentence on what papers you will show. answer: 2-4 short sentences answering the question. nobel: 1 sentence intro",\n "keywords":"an English query for a paper database: the 1-4 key concepts, synonyms joined with OR, multi-word terms in double quotes, e.g. \\"quantum gravity\\" OR \\"loop quantum gravity\\". Empty for nobel",\n "days":30,\n "sort":"new or top (top only if they want the most important / most cited)",\n "nobel":[]}\n"days": 2 if they say today, 7 for this week, otherwise 30.\nFor "nobel" only: list the fields they asked about; if they did not name one, use Physics, Chemistry, Physiology or Medicine, Economic Sciences. Each: {"key":"physics|chemistry|medicine|economics|literature|peace","field":"field name in ${L}","people":[{"name":"full name in Latin letters","for":"the discovery, in plain ${L}, max 14 words","chance":12}]} with 4 people per field. Only people you believe are alive and have not already won a Nobel prize. "chance" is your honest rough % chance that they win within the next 5 years (usually 3-25).`;
}

async function authorStats(name) {
  try {
    const j = await getJSON(`https://api.openalex.org/authors?search=${encodeURIComponent(name)}&per_page=5&select=id,display_name,cited_by_count,summary_stats,last_known_institutions&mailto=synapse@example.com`, 8000);
    const a = (j.results || []).sort((x, y) => y.cited_by_count - x.cited_by_count)[0];
    return a ? { id: a.id.split("/").pop(), h: a.summary_stats?.h_index ?? null, cites: a.cited_by_count, inst: (a.last_known_institutions || [])[0]?.display_name || "" } : {};
  } catch { return {}; }
}
// already a Nobel laureate? (official open API; any error counts as "not known")
const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
async function laureate(name) {
  try {
    const j = await getJSON(`https://api.nobelprize.org/2.1/laureates?name=${encodeURIComponent(name)}&limit=5`, 6000);
    const n = norm(name).split(" "), last = n[n.length - 1], first = n[0];
    const hit = (j.laureates || []).find(l => { const f = norm(l.fullName?.en || l.knownName?.en || l.orgName?.en); return f.includes(last) && f.includes(first); });
    return hit ? (hit.nobelPrizes || []).map(p => p.awardYear).join(", ") || "yes" : null;
  } catch { return null; }
}

const mem = new Map();
module.exports = async (req, res) => {
  const lang = req.query?.lang === "en" ? "en" : "el", q = clip(req.query?.q, 300);
  if (!q) return res.status(400).json({ error: "missing" });
  if (!process.env.GEMINI_API_KEY) { res.setHeader("Cache-Control", "no-store"); return res.status(503).json({ error: "no-key" }); }
  const k = lang + "|" + q.toLowerCase();
  try {
    let body = mem.get(k);
    if (!body) {
      const g = await gemini(prompt(q, lang), process.env.GEMINI_API_KEY, { budget: 30000, maxTokens: 3072 });
      const kind = ["search", "nobel", "answer"].includes(g.kind) ? g.kind : "search";
      body = { kind, title: clip(g.title, 120), answer: clip(g.answer, 900), keywords: kind === "nobel" ? "" : clip(g.keywords, 300), days: [2, 7, 30].includes(+g.days) ? +g.days : 30, sort: g.sort === "top" ? "top" : "new" };
      if (kind !== "nobel" && !body.keywords) body.keywords = q;
      if (kind === "nobel") {
        const fields = listOf(g, "nobel", "fields").filter(f => NOBEL_KEYS.includes(f.key)).slice(0, 6)
          .map(f => ({ key: f.key, field: clip(f.field, 60), people: listOf(f, "people", "candidates").filter(p => p && p.name).slice(0, 5).map(p => ({ name: clip(p.name, 80), for: clip(p.for, 200), chance: Math.max(1, Math.min(60, Math.round(+p.chance || 0))) })) }));
        // check every candidate in parallel against the open databases
        await Promise.all(fields.flatMap(f => f.people.map(async p => {
          const [st, won] = await Promise.all([f.key === "literature" || f.key === "peace" ? {} : authorStats(p.name), laureate(p.name)]);
          Object.assign(p, st); if (won) p.won = won;
        })));
        fields.forEach(f => { f.people = f.people.filter(p => !p.won).sort((a, b) => b.chance - a.chance); });
        body.nobel = fields.filter(f => f.people.length);
        if (!body.nobel.length) throw Object.assign(new Error("no candidates"), { status: 502 });
      }
      if (mem.size > 200) mem.clear();
      mem.set(k, body);
      console.log("ask", lang, kind, JSON.stringify(q).slice(0, 80), "->", body.keywords || (body.nobel || []).length + " fields");
    }
    res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=3600");
    res.status(200).json(body);
  } catch (e) {
    console.log("ask error", String(e));
    res.setHeader("Cache-Control", "no-store");
    res.status(e.status === 429 ? 503 : 502).json({ error: String(e.message || e) });
  }
};
