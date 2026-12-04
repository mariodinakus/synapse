// Research tools built on OpenAlex + Gemini (free tier), one answer per question cached at the edge:
//   ?mode=check&q=<a news headline or claim>      does the research back it up? (exaggerated, in mice, small study…)
//   ?mode=debate&t=<title>&a=<abstract>           which studies agree with a paper and which disagree
//   ?mode=timeline&q=<topic>                       how we got here: milestones by year and how fast the research grows
// Optional &k=<English keywords> skips the step that turns the text into a search query.
const { gemini, getJSON, abstractOf, clip, listOf, idxOf } = require("./_gemini");

const SEL = "&select=id,doi,display_name,abstract_inverted_index,primary_location,publication_date,publication_year,cited_by_count,type&mailto=synapse@example.com";
const work = w => ({ title: w.display_name || "", abstract: abstractOf(w.abstract_inverted_index), url: w.doi || w.id, venue: w.primary_location?.source?.display_name || "", year: w.publication_year, date: w.publication_date, cites: w.cited_by_count || 0, preprint: w.type === "preprint", review: w.type === "review" });
const english = x => (x.match(/\b(the|and|of|to|in|is|was|with|for|that|we)\b/gi) || []).length / Math.max(1, x.split(/\s+/).length) > .06;

async function toQuery(text, key, what) {
  const g = await gemini(`Turn this into a search for a scientific paper database (OpenAlex, English). ${what}\n"""${clip(text, 800)}"""\nReply as JSON: {"query":"2-5 key English terms, no quotes or operators","claim":"the claim or topic restated in one short English sentence"}`, key, { budget: 15000, maxTokens: 400 });
  return { query: clip(g.query, 120).replace(/["()]/g, ""), claim: clip(g.claim, 300) };
}
async function search(q, n = 25, extra = "", sort = "") {
  const go = s => getJSON(`https://api.openalex.org/works?search=${encodeURIComponent(s)}&filter=has_abstract:true,type:article|review|preprint${extra}&per_page=${n}${sort}${SEL}`, 15000).then(j => (j.results || []).map(work));
  let r = await go(q).catch(() => []);
  if (r.length < 5 && q.split(" ").length > 2) r = r.concat(await go(q.split(" ").slice(0, 2).join(" ")).catch(() => [])); // fewer words when nothing matches
  const seen = new Set();
  return r.filter(x => x.title && x.abstract.length > 200 && english(x.abstract) && !seen.has(x.url) && seen.add(x.url));
}
const list = ps => ps.map((x, i) => `#${i} [${x.venue || "?"}, ${x.year}${x.review ? ", review" : ""}${x.preprint ? ", preprint (not peer-reviewed)" : ""}; cited ${x.cites}]\nTitle: ${x.title}\nAbstract: ${clip(x.abstract, 900)}`).join("\n\n");
// words that mix Greek with Latin or Cyrillic letters are model typos: drop those lines
const bad = (...xs) => /[\u0400-\u04ff\u0590-\u06ff\u3040-\u9fff]|[\u0370-\u03ff][a-z]|[a-z][\u0370-\u03ff]/i.test(xs.join(" "));
const pub = x => ({ title: x.title, url: x.url, venue: x.venue, year: x.year, cites: x.cites, preprint: x.preprint, review: x.review });

async function check(q, k, key, L) {
  const { query, claim } = k ? { query: k, claim: q } : await toQuery(q, key, "It is a news headline or a claim; search for the studies behind it.");
  const ps = (await search(query, 25)).slice(0, 14);
  if (!ps.length) return { mode: "check", query, verdict: "unclear", verdict_text: "", explain: "", flags: [], studies: [] };
  const g = await gemini(`A reader saw this in the news or on social media:\n"""${clip(q, 800)}"""\n\nHere are the most relevant scientific papers we found:\n\n${list(ps)}\n\nAct as a careful, fair science journalist. Using ONLY these papers, judge how well the research backs up the claim. Watch for: results only in animals or cells, small samples, correlation presented as cause, a single study, preprints, old results, effects much smaller than the headline suggests, or papers that study something different. Write in ${L}, plain words for a non-expert.\nReply as JSON: {"verdict":"true|mostly_true|exaggerated|misleading|false|unclear","verdict_text":"one short sentence verdict","explain":"2-4 short sentences: what the research actually shows","flags":[{"k":"animals|cells|small_sample|correlation|single_study|preprint|old|different|small_effect|no_evidence","text":"1 short sentence, specific to these papers"}],"studies":[{"i":0,"stance":"supports|against|mixed|related","note":"1 short sentence: what this paper found"}]} with at most 6 studies, the most relevant first. Use "unclear" if the papers do not address the claim.`, key, { budget: 40000, full: true, maxTokens: 4096 });
  const used = new Set();
  return {
    mode: "check", query, claim, verdict: ["true", "mostly_true", "exaggerated", "misleading", "false", "unclear"].includes(g.verdict) ? g.verdict : "unclear",
    verdict_text: clip(g.verdict_text, 300), explain: clip(g.explain, 900),
    flags: listOf(g, "flags").filter(f => f && f.text && !bad(f.text)).slice(0, 6).map(f => ({ k: clip(f.k, 20), text: clip(f.text, 250) })),
    studies: listOf(g, "studies").map((x, n) => ({ x, i: idxOf(x, n) })).filter(({ x, i }) => ps[i] && !bad(x.note || "") && !used.has(i) && used.add(i)).slice(0, 6).map(({ x, i }) => ({ ...pub(ps[i]), stance: clip(x.stance, 12), note: clip(x.note, 300) })),
  };
}

async function debate(t, a, k, key, L) {
  const { query } = k ? { query: k } : await toQuery(t + ". " + clip(a, 500), key, "It is a paper; search for other studies on the same question.");
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  let ps = (await search(query, 30)).filter(x => norm(x.title) !== norm(t));
  if (ps.length < 6) { // niche paper: widen the search with the title's own words
    const tq = t.replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter(w => w.length > 3).slice(0, 6).join(" ");
    const more = tq ? await search(tq, 25).catch(() => []) : [];
    const have = new Set(ps.map(x => x.url));
    ps = ps.concat(more.filter(x => !have.has(x.url) && norm(x.title) !== norm(t)));
  }
  ps = ps.slice(0, 16);
  if (!ps.length) return { mode: "debate", query, summary: "", items: [] };
  const g = await gemini(`This paper:\nTitle: ${t}\nAbstract: ${clip(a, 1200)}\n\nOther studies on a similar question:\n\n${list(ps)}\n\nWhich of these studies AGREE with the paper's main finding and which DISAGREE or find something different? If few study exactly the same question, still include the closest ones (same topic, method or setting) with stance "related", so the reader always sees the research around this paper. Write in ${L}, plain words.\nReply as JSON: {"summary":"2-3 sentences: is the field in agreement or is there a real debate, and why results may differ (different people, methods, doses…)","items":[{"i":0,"stance":"agrees|disagrees|mixed|related","note":"1 short sentence: what this study found"}]} with at most 8 items, disagreeing ones first.`, key, { budget: 40000, full: true, maxTokens: 4096 });
  const used = new Set();
  return {
    mode: "debate", query, summary: clip(g.summary, 800),
    items: listOf(g, "items").map((x, n) => ({ x, i: idxOf(x, n) })).filter(({ x, i }) => ps[i] && !bad(x.note || "") && !used.has(i) && used.add(i) && /agree|disagree|mixed|related/.test(x.stance || "")).slice(0, 8).map(({ x, i }) => ({ ...pub(ps[i]), stance: x.stance, note: clip(x.note, 300) })),
  };
}

async function timeline(q, k, key, L) {
  const { query, claim } = k ? { query: k, claim: q } : await toQuery(q, key, "It is a research topic; the user wants its history.");
  const enc = encodeURIComponent(query);
  const [byYear, top] = await Promise.all([
    getJSON(`https://api.openalex.org/works?search=${enc}&group_by=publication_year&mailto=synapse@example.com`, 15000).then(j => (j.group_by || []).map(x => ({ y: +x.key, n: x.count })).filter(x => x.y >= 1900 && x.y <= new Date().getUTCFullYear()).sort((a, b) => a.y - b.y)).catch(() => []),
    search(query, 50, "", "&sort=cited_by_count:desc"),
  ]);
  if (!top.length) return { mode: "timeline", query, intro: "", years: byYear, items: [] };
  const ps = top.slice(0, 40);
  const g = await gemini(`Topic: ${claim || q}\nThese are the most cited papers on it:\n\n${list(ps)}\n\nBuild a short history of this topic for curious non-experts, in ${L}: pick 7-12 milestone papers (real turning points: first discovery, key method, first use in people, big trials…), in chronological order. Use only what the abstracts say.\nReply as JSON: {"intro":"2-3 plain sentences: what this topic is and how it grew","items":[{"i":0,"headline":"plain ${L} title of the milestone, max 10 words","what":"1-2 sentences: what happened and why it mattered"}]}`, key, { budget: 40000, full: true, maxTokens: 4096 });
  const used = new Set();
  const items = listOf(g, "items").map((x, n) => ({ x, i: idxOf(x, n) })).filter(({ x, i }) => ps[i] && x.headline && !bad(x.headline, x.what || "") && !used.has(i) && used.add(i)).map(({ x, i }) => ({ ...pub(ps[i]), headline: clip(x.headline, 140), what: clip(x.what, 400) })).sort((a, b) => a.year - b.year);
  return { mode: "timeline", query, intro: clip(g.intro, 700), years: byYear, items };
}

const mem = new Map();
module.exports = async (req, res) => {
  const lang = req.query?.lang === "en" ? "en" : "el", L = lang === "el" ? "Greek" : "English", mode = req.query?.mode;
  const q = clip(req.query?.q, 800), t = clip(req.query?.t, 400), a = clip(req.query?.a, 1500), k = clip(req.query?.k, 160).replace(/["()]/g, "");
  if (!["check", "debate", "timeline"].includes(mode) || (mode === "debate" ? !t : !q)) return res.status(400).json({ error: "missing" });
  const key = process.env.GEMINI_API_KEY;
  if (!key) { res.setHeader("Cache-Control", "no-store"); return res.status(503).json({ error: "no-key" }); }
  const ck = [mode, lang, q || t, k].join("|").toLowerCase();
  try {
    let body = mem.get(ck);
    if (!body) {
      body = mode === "check" ? await check(q, k, key, L) : mode === "debate" ? await debate(t, a, k, key, L) : await timeline(q, k, key, L);
      if (mem.size > 300) mem.clear();
      mem.set(ck, body);
      console.log("research", mode, lang, JSON.stringify((q || t).slice(0, 60)), "->", body.query, (body.studies || body.items || []).length);
    }
    res.setHeader("Cache-Control", "s-maxage=604800, stale-while-revalidate=86400");
    res.status(200).json(body);
  } catch (e) {
    console.log("research error", mode, String(e));
    res.setHeader("Cache-Control", "no-store");
    res.status(e.status === 429 ? 503 : 502).json({ error: String(e.message || e) });
  }
};
