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
  return `You are the search assistant of SYNAPSE, an app that shows new scientific papers to curious non-experts. The reader wrote (in any language):\n"""${q}"""\n\nDecide what they want:\n- "search": papers / research / news on a topic.\n- "nobel": Nobel prize candidates, favourites or chances.\n- "answer": a general science question that needs a short explanation (also give a search for related papers).\n- "check": they pasted a news headline / social media claim, or ask whether something is really true ("is it true that…", "I read that…").\n- "timeline": they want the history of a topic, how it developed, how we got here.\n\nReply as JSON:\n{"kind":"search|nobel|answer|check|timeline",\n "title":"short heading in ${L}, max 8 words",\n "answer":"in ${L}, plain words. search: 1 sentence on what papers you will show. answer: 2-4 short sentences answering the question. nobel: 1 sentence intro",\n "keywords":"an English query for a paper database: the 1-4 key concepts, synonyms joined with OR, multi-word terms in double quotes, e.g. \\"quantum gravity\\" OR \\"loop quantum gravity\\". Empty for nobel",\n "terms":"the same 2-5 key English terms as plain words, no quotes or OR (for check and timeline)",\n "days":30,\n "sort":"new or top (top only if they want the most important / most cited)",\n "nobel":[]}\n"days": 2 if they say today, 7 for this week, otherwise 30.\nFor "nobel" only: list the fields they asked about; if they did not name one, use Physics, Chemistry, Physiology or Medicine, Economic Sciences. Each: {"key":"physics|chemistry|medicine|economics|literature|peace","field":"field name in ${L}","people":[{"name":"full name in Latin letters","for":"the discovery, in plain ${L}, max 14 words","chance":12}]} with 6 people per field. Only people you believe are alive and have not already won a Nobel prize. "chance" is your honest rough % chance that they win within the next 5 years (usually 3-25).`;
}

async function authorStats(name) {
  try {
    const j = await getJSON(`https://api.openalex.org/authors?search=${encodeURIComponent(name)}&per_page=5&select=id,display_name,cited_by_count,summary_stats,last_known_institutions&mailto=synapse@example.com`, 8000);
    const a = (j.results || []).sort((x, y) => y.cited_by_count - x.cited_by_count)[0];
    return a ? { id: a.id.split("/").pop(), h: a.summary_stats?.h_index ?? null, cites: a.cited_by_count, inst: (a.last_known_institutions || [])[0]?.display_name || "" } : {};
  } catch { return {}; }
}
// already a Nobel laureate? The official open API's full list, loaded once per instance and matched by first + last name
const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
let LAUR = null;
function laureates() {
  return LAUR = LAUR || getJSON("https://api.nobelprize.org/2.1/laureates?limit=1200", 9000)
    .then(j => (j.laureates || []).map(l => ({ n: norm(l.fullName?.en || l.knownName?.en || ""), y: (l.nobelPrizes || []).map(p => p.awardYear).join(", ") })).filter(l => l.n))
    .catch(e => { console.log("nobel api", String(e)); LAUR = null; return []; });
}
async function laureate(name) {
  const n = norm(name).split(" "), first = n[0], last = n[n.length - 1];
  const hit = (await laureates()).find(l => { const w = l.n.split(" "); return w.includes(last) && w.includes(first); });
  return hit ? hit.y || "yes" : null;
}
// Wikidata: has this person died, or did they win a Nobel (any field)? Any error counts as "not known"
const NOBEL_Q = new Set(["Q38104", "Q44585", "Q80061", "Q47170", "Q37922", "Q35637"]);
async function wikidata(name) {
  try {
    const s = await getJSON(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&type=item&limit=3&format=json`, 6000);
    const ids = (s.search || []).map(x => x.id); if (!ids.length) return {};
    const e = await getJSON(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join("|")}&props=claims&format=json`, 6000);
    const ent = ids.map(id => e.entities?.[id]).find(x => (x?.claims?.P31 || []).some(c => c.mainsnak?.datavalue?.value?.id === "Q5"));
    if (!ent) return {};
    const dead = (ent.claims.P570 || []).length > 0;
    const won = (ent.claims.P166 || []).some(c => NOBEL_Q.has(c.mainsnak?.datavalue?.value?.id));
    return { dead, won };
  } catch { return {}; }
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
      const g = await gemini(prompt(q, lang), process.env.GEMINI_API_KEY, { budget: 32000, maxTokens: 4096, full: /n[oó]bel|ν[οό]μπελ/i.test(q) });
      const kind = ["search", "nobel", "answer", "check", "timeline"].includes(g.kind) ? g.kind : "search";
      body = { kind, title: clip(g.title, 120), answer: clip(g.answer, 900), keywords: kind === "nobel" ? "" : clip(g.keywords, 300), days: [2, 7, 30].includes(+g.days) ? +g.days : 30, sort: g.sort === "top" ? "top" : "new", terms: clip(g.terms, 120).replace(/["()]/g, "") };
      if (kind !== "nobel" && !body.keywords) body.keywords = q;
      if (kind === "nobel") {
        const fields = listOf(g, "nobel", "fields").filter(f => NOBEL_KEYS.includes(f.key)).slice(0, 6)
          .map(f => ({ key: f.key, field: clip(f.field, 60), people: listOf(f, "people", "candidates").filter(p => p && p.name).slice(0, 5).map(p => ({ name: clip(p.name, 80), for: clip(p.for, 200), chance: Math.max(1, Math.min(60, Math.round(+p.chance || 0))) })) }));
        // check every candidate in parallel against the open databases
        await Promise.all(fields.flatMap(f => f.people.map(async p => {
          const [st, won, wd] = await Promise.all([f.key === "literature" || f.key === "peace" ? {} : authorStats(p.name), laureate(p.name), wikidata(p.name)]);
          Object.assign(p, st); if (won || wd.won) p.won = won || "yes"; if (wd.dead) p.dead = true;
        })));
        const out = fields.flatMap(f => f.people.filter(p => p.won || p.dead).map(p => p.name + (p.won ? " (won)" : " (died)")));
        if (out.length) console.log("ask nobel removed:", out.join(", "));
        fields.forEach(f => { f.people = f.people.filter(p => !p.won && !p.dead && !/[Ѐ-ӿ]/.test(p.for)).sort((a, b) => b.chance - a.chance).slice(0, 4).map(({ won, dead, ...p }) => p); });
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
