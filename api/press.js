// Science in the press, with the paper behind each story:
// news feeds (ScienceDaily, Phys.org, MedicalXpress) -> the DOI quoted in each article -> the paper on OpenAlex
// -> Gemini compares what the headline says with what the paper's abstract says.
// GET /api/press?lang=el|en   (cached 3 hours; without Gemini the stories and papers are still returned)
const { gemini, getJSON, getText, abstractOf, clip, listOf, idxOf } = require("./_gemini");

const FEEDS = [
  ["ScienceDaily", "https://www.sciencedaily.com/rss/top/science.xml"],
  ["ScienceDaily", "https://www.sciencedaily.com/rss/top/health.xml"],
  ["Phys.org", "https://phys.org/rss-feed/"],
  ["MedicalXpress", "https://medicalxpress.com/rss-feed/"],
];
const bad = (...xs) => /[\u0400-\u04ff\u0590-\u06ff\u3040-\u9fff]|[\u0370-\u03ff\u1f00-\u1fff][a-z\u00c0-\u024f]|[a-z\u00c0-\u024f][\u0370-\u03ff\u1f00-\u1fff]/i.test(xs.join(" "));
// in Greek mode a sentence with no Greek letters was left untranslated
const notL = (L, s) => L === "Greek" && !/[\u0370-\u03ff]/.test(s || "");
const ent = s => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/\s+/g, " ").trim();
const tag = (x, t) => ent((x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, "i")) || [])[1]);

async function feed([src, url]) {
  const x = await getText(url, 8000);
  return (x.match(/<item[\s>][\s\S]*?<\/item>/gi) || []).slice(0, 12).map(it => ({ src, title: tag(it, "title"), link: tag(it, "link") || tag(it, "guid"), text: clip(tag(it, "description"), 400), date: new Date(tag(it, "pubDate") || Date.now()).toISOString(), img: (it.match(/<media:thumbnail[^>]+url="([^"]+)"/i) || it.match(/<enclosure[^>]+url="([^"]+)"/i) || [])[1] || "" }))
    .filter(n => n.title && /^https?:/.test(n.link));
}
// the first DOI an article quotes (its "journal reference" / "more information" box)
async function doiIn(link) {
  const h = (await getText(link, 7000)).replace(/&#x2F;|%2F/gi, "/");
  // prefer the article's own reference box over DOIs quoted elsewhere on the page
  const at = ["journal_references", "Journal Reference", "Journal reference", "More information", "More Information"].map(k => h.indexOf(k)).filter(i => i >= 0).sort((x, y) => x - y)[0];
  const re = /\b(10\.\d{4,9}\/[^\s"'<>&]+)/;
  const m = (at != null && h.slice(at, at + 6000).match(re)) || h.match(re);
  return m ? m[1].replace(/[.,;)\]]+$/, "").toLowerCase() : null;
}

const mem = new Map();
module.exports = async (req, res) => {
  const lang = req.query?.lang === "en" ? "en" : "el", L = lang === "el" ? "Greek" : "English";
  const ck = lang + "|" + Math.floor(Date.now() / 108e5);
  if (mem.has(ck)) { res.setHeader("Cache-Control", "s-maxage=10800, stale-while-revalidate=3600"); return res.status(200).json(mem.get(ck)); }
  const lists = await Promise.all(FEEDS.map(f => feed(f).catch(e => (console.log("press feed", f[1], String(e)), []))));
  const seen = new Set();
  // take the newest stories, alternating between sources
  const all = [], mx = Math.max(0, ...lists.map(l => l.length));
  for (let i = 0; i < mx; i++) for (const l of lists) if (l[i] && !seen.has(l[i].title.toLowerCase()) && seen.add(l[i].title.toLowerCase())) all.push(l[i]);
  const news = all.slice(0, 20);
  const dois = await Promise.all(news.map(n => doiIn(n.link).catch(() => null)));
  news.forEach((n, i) => n.doi = dois[i]);
  const want = [...new Set(dois.filter(Boolean))];
  let works = {};
  if (want.length) try {
    const j = await getJSON(`https://api.openalex.org/works?filter=doi:${want.map(encodeURIComponent).join("|")}&per_page=50&select=id,doi,display_name,abstract_inverted_index,primary_location,publication_date,cited_by_count,type,best_oa_location,open_access&mailto=synapse@example.com`, 12000);
    for (const w of j.results || []) works[String(w.doi || "").replace(/^https:\/\/doi\.org\//, "").toLowerCase()] = w;
  } catch (e) { console.log("press openalex", String(e)); }
  let items = news.map(n => {
    const w = n.doi && works[n.doi];
    return { ...n, paper: w ? { title: w.display_name, url: w.doi || w.id, venue: w.primary_location?.source?.display_name || "", date: w.publication_date, cites: w.cited_by_count || 0, preprint: w.type === "preprint", pdf: w.best_oa_location?.pdf_url || "", oa: !!w.open_access?.is_oa, abstract: abstractOf(w.abstract_inverted_index) } : n.doi ? { url: "https://doi.org/" + n.doi, title: "", venue: "", abstract: "" } : null };
  });
  let ai = false;
  const key = process.env.GEMINI_API_KEY;
  if (key && items.length) try {
    const g = await gemini(`You are a careful science journalist writing for curious non-experts, in ${L}. Below are science news stories; some have the abstract of the research paper they are about.

${items.map((x, i) => `#${i} [${x.src}] Headline: ${x.title}\nTeaser: ${x.text}${x.paper?.abstract ? `\nPaper (${x.paper.venue || "?"}, published ${x.paper.date || "?"}${x.paper.preprint ? ", preprint" : ""}): ${x.paper.title}\nAbstract: ${clip(x.paper.abstract, 900)}` : "\nPaper: not available"}`).join("\n\n")}

For every story write: a plain headline (max 11 words), "news": one sentence on what the story claims, and, only when there is an abstract, "paper": one sentence on what the paper actually found (study type, who/what was studied, size when given) and "verdict". Be strict, like a science editor who hates hype:
- "hyped" if the headline or teaser claims more than the abstract shows: results in cells, test tubes or animals told as if about people ("your body", "human"), a correlation told as a cause, a simulation or model told as a real-world result, a small or early study told as a breakthrough, "could/may" turned into "does".
- "different" if the paper studies another question than the story (a different finding, an old review, or a paper from years earlier that is only background).
- "fair" only when the headline matches what the abstract actually shows.
Copy names exactly.
Reply as JSON: {"items":[{"i":0,"headline":"","news":"","paper":"","verdict":"fair|hyped|different"}]}`, key, { budget: 45000, maxTokens: 6000, full: true });
    for (const [n, x] of listOf(g, "items").entries()) {
      const i = idxOf(x, n), it = items[i];
      if (!it || !x.headline || bad(x.headline, x.news || "", x.paper || "") || notL(L, x.headline)) continue;
      it.headline = clip(x.headline, 140); it.news = clip(x.news, 300);
      if (it.paper?.abstract && x.paper) { it.paper_l = clip(x.paper, 350); it.verdict = ["fair", "hyped", "different"].includes(x.verdict) ? x.verdict : ""; }
    }
    ai = true;
  } catch (e) { console.log("press gemini", String(e)); }
  // fixed rules on top of the model: lab or animal work told as if about people, and stories quoting an old paper
  for (const it of items) {
    const A = (it.paper?.abstract || "").toLowerCase();
    if (A) {
      const lab = /\b(in vitro|cell lines?|cultured cells|mice|mouse|murine|rats?|zebrafish|drosophila|organoids?|yeast)\b/.test(A) && !/\b(patients|participants|volunteers|human subjects|cohort|adults|children|biobank)\b/.test(A);
      const people = /\b(human|humans|your body|people|patients|men|women)\b/i.test(it.title + " " + it.text);
      if (lab && people && it.verdict !== "different") { it.verdict = "hyped"; it.rule = "lab"; }
    }
    const py = Date.parse(it.paper?.date || ""), ny = Date.parse(it.date);
    if (it.paper?.title && py && ny - py > 540 * 864e5 && it.verdict !== "hyped" && it.rule !== "lab") { it.verdict = "old"; it.rule = "old"; }
  }
  items = items.map(x => (x.paper && delete x.paper.abstract, x));
  const body = { ai, items, at: new Date().toISOString() };
  if (items.length && (ai || !key)) { if (mem.size > 10) mem.clear(); mem.set(ck, body); }
  console.log("press", lang, items.length, "stories,", items.filter(x => x.paper?.title).length, "papers, ai", ai);
  res.setHeader("Cache-Control", items.length && (ai || !key) ? "s-maxage=10800, stale-while-revalidate=3600" : "s-maxage=300");
  res.status(200).json(body);
};
