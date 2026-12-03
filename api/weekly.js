// Weekly Top 5: the five papers people talked about most during one week (Monday to Sunday),
// ranked by Hacker News votes, each explained in plain words by Gemini (one call per edition and
// language). The answer is cached at the edge, so the whole app shares one result per week.
const { gemini, getJSON, getText, abstractOf, clip, listOf, idxOf } = require("./_gemini");

const HND = ["arxiv.org", "nature.com", "science.org", "biorxiv.org", "medrxiv.org", "doi.org", "pnas.org", "cell.com", "thelancet.com", "nejm.org", "plos.org", "springer.com", "acm.org", "wiley.com", "frontiersin.org", "pubmed.ncbi.nlm.nih.gov", "openreview.net", "sciencedirect.com", "bmj.com", "jamanetwork.com", "royalsocietypublishing.org", "iacr.org"];
const paperDoi = u => { let m = u.match(/nature\.com\/articles\/(s[\w-]+|nature\d+|ncomms\d+)/i); if (m) return "10.1038/" + m[1];
  m = u.match(/10\.\d{4,9}\/[^\s?#&]+/); return m ? decodeURIComponent(m[0]).replace(/\.(full|pdf|abstract)(\.pdf)?$|\/(full|abstract|pdf)$|v\d+$/i, "") : null; };
const arxivId = u => (u.match(/arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5})/) || [])[1];
const iso = d => d.toISOString().slice(0, 10);

// the edition is named after its Sunday; on a Sunday the edition is this week's, so far
function edition(w) {
  const now = new Date(), today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let sun = new Date(today - today.getUTCDay() * 864e5);
  if (w && /^\d{4}-\d{2}-\d{2}$/.test(w)) { const d = new Date(w + "T00:00:00Z"); if (d.getUTCDay() === 0 && d <= today && d > today - 120 * 864e5) sun = d; }
  const from = new Date(+sun - 6 * 864e5), end = new Date(+sun + 864e5 - 1000);
  return { sun, from, end, done: end < now };
}

function prompt(items, lang) {
  const L = lang === "el" ? "Greek" : "English";
  const list = items.map((p, i) => `#${i}\nTitle: ${p.title}\nWhere: ${p.venue}\nAbstract: ${clip(p.abstract, 1800) || "(no abstract, use the title only and be careful)"}`).join("\n\n");
  return `These are the five scientific papers people talked about most this week. For a curious teenager, explain each one in ${L}: plain everyday words, short sentences, no jargon. Only use what the abstract says; never invent numbers or claims.\n\n${list}\n\nReply as JSON: {"items":[{"i":0,"title":"a short plain-words title in ${L} (max 12 words)","simple":"1-2 sentences: what they did and found","why":"1 sentence: why people care"}, ...]} with one entry per paper, in the same order.`;
}

async function topWeek(ed) {
  const a = Math.floor(ed.from / 1000), b = Math.floor(Math.min(+ed.end, Date.now()) / 1000);
  const res = await Promise.all(HND.map(d => getJSON(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(d)}&restrictSearchableAttributes=url&tags=story&numericFilters=${encodeURIComponent(`created_at_i>=${a},created_at_i<=${b},points>20`)}&hitsPerPage=30&attributesToRetrieve=title,url,points,num_comments,objectID,created_at`).then(j => j.hits || []).catch(() => [])));
  const seen = new Set(), byPaper = new Set();
  const hits = res.flat().filter(h => h.url && !seen.has(h.objectID) && seen.add(h.objectID) && (arxivId(h.url) || paperDoi(h.url)))
    .sort((x, y) => y.points - x.points)
    .filter(h => { const k = arxivId(h.url) || paperDoi(h.url).toLowerCase(); if (byPaper.has(k)) return false; byPaper.add(k); return true; })
    .slice(0, 12);
  const ax = hits.map(h => arxivId(h.url)).filter(Boolean), dois = hits.filter(h => !arxivId(h.url)).map(h => paperDoi(h.url));
  const byAx = {}, byDoi = {};
  await Promise.all([
    ax.length && getText(`https://export.arxiv.org/api/query?id_list=${ax.join(",")}&max_results=${ax.length}`).then(x => {
      for (const e of x.split("<entry>").slice(1)) {
        const g = tg => ((e.match(new RegExp(`<${tg}[^>]*>([\\s\\S]*?)</${tg}>`)) || [])[1] || "").replace(/\s+/g, " ").trim();
        const id = (g("id").match(/abs\/(\d{4}\.\d{4,5})/) || [])[1]; if (!id) continue;
        byAx[id] = { title: g("title"), abstract: g("summary"), venue: "arXiv", date: g("published").slice(0, 10), authors: [...e.matchAll(/<name>([^<]+)<\/name>/g)].map(m => m[1]).slice(0, 4), url: "https://arxiv.org/abs/" + id };
      } }).catch(e => console.log("arxiv", String(e))),
    dois.length && getJSON(`https://api.openalex.org/works?filter=doi:${dois.map(encodeURIComponent).join("|")}&per_page=50&select=doi,display_name,abstract_inverted_index,primary_location,publication_date,authorships&mailto=synapse@example.com`).then(j => (j.results || []).forEach(w => {
      byDoi[(w.doi || "").replace(/^https:\/\/doi\.org\//, "").toLowerCase()] = { title: w.display_name, abstract: abstractOf(w.abstract_inverted_index), venue: w.primary_location?.source?.display_name || "", date: w.publication_date, authors: (w.authorships || []).slice(0, 4).map(x => x.author.display_name), url: w.doi };
    })).catch(e => console.log("openalex", String(e))),
  ]);
  const out = hits.map(h => { const k = arxivId(h.url), d = paperDoi(h.url); const p = k ? byAx[k] : byDoi[(d || "").toLowerCase()];
    return { title: p?.title || h.title, abstract: p?.abstract || "", venue: p?.venue || new URL(h.url).hostname.replace(/^www\./, ""), date: p?.date || h.created_at.slice(0, 10), authors: p?.authors || [], url: p?.url || h.url, pts: h.points, cm: h.num_comments, hn: h.objectID }; });
  // papers with an abstract first (they can be explained), the order by votes otherwise kept
  return [...out.filter(p => p.abstract), ...out.filter(p => !p.abstract)].slice(0, 5).sort((x, y) => y.pts - x.pts);
}

const mem = new Map();
module.exports = async (req, res) => {
  const lang = req.query?.lang === "en" ? "en" : "el", ed = edition(req.query?.w), k = iso(ed.sun) + lang;
  try {
    let body = mem.get(k);
    if (!body) {
      const items = await topWeek(ed);
      let ai = false;
      console.log("weekly", iso(ed.sun), lang, items.length, "papers");
      if (items.length && process.env.GEMINI_API_KEY) {
        try {
          const j = await gemini(prompt(items, lang), process.env.GEMINI_API_KEY, { budget: 50000, full: true });
          listOf(j, "items", "papers").forEach((x, n) => { const p = items[idxOf(x, n)]; if (p) Object.assign(p, { plain: clip(x.title, 160), simple: clip(x.simple, 500), why: clip(x.why, 300) }); });
          ai = items.some(p => p.simple);
          if (!ai) console.log("weekly ai: unusable answer", JSON.stringify(j).slice(0, 400));
        } catch (e) { console.log("weekly ai", String(e)); }
      }
      items.forEach(p => { p.abstract = clip(p.abstract, 2500); });
      body = { edition: iso(ed.sun), from: iso(ed.from), to: iso(ed.sun), done: ed.done, ai, items };
      if (ai && ed.done) { if (mem.size > 40) mem.clear(); mem.set(k, body); }
    }
    // a finished week never changes; this week's edition is refreshed every few hours; without AI, retry soon
    res.setHeader("Cache-Control", !body.ai ? "s-maxage=1800" : body.done ? "s-maxage=2592000, stale-while-revalidate=86400" : "s-maxage=10800, stale-while-revalidate=3600");
    res.status(200).json(body);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    res.status(502).json({ error: String(e.message || e) });
  }
};
