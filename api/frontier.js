// FRONTIER INDEX: how hard research is pushing against the limits of what we know, measured live from OpenAlex.
// For each big open problem we count papers in the last 90 days, the same 90 days a year ago, and how many of
// the recent ones say in their title/abstract that they hit a wall ("open problem", "remains unclear", "fundamental limit"…).
//   activity  = papers in the last 90 days
//   momentum  = growth vs the same window a year ago
//   wall      = share of recent papers that name an open limit or unsolved question
//   pressure  = 0–100: wall share (scaled) × momentum, so a field scores high when it is growing AND reporting walls
// Cached at the edge for 6 hours.
const { getJSON, abstractOf, clip } = require("./_gemini");

const P = [
  { k: "consciousness", el: "Συνείδηση: πώς ο εγκέφαλος γεννά την εμπειρία", en: "Consciousness: how the brain makes experience", q: '"consciousness" OR "conscious experience" OR "hard problem"', g: "mind" },
  { k: "brain", el: "Όρια της ανθρώπινης σκέψης και μνήμης", en: "Limits of human thinking and memory", q: '"working memory capacity" OR "cognitive limits" OR "bounded rationality" OR "cognitive capacity"', g: "mind" },
  { k: "agi", el: "Τεχνητή γενική νοημοσύνη και τα όριά της", en: "General AI and its limits", q: '"artificial general intelligence" OR "reasoning limits" OR "scaling laws" OR "AI alignment"', g: "mind" },
  { k: "pnp", el: "Όρια του υπολογισμού (P vs NP, πολυπλοκότητα)", en: "Limits of computation (P vs NP, complexity)", q: '"P versus NP" OR "P vs NP" OR "computational complexity" OR "NP-hard"', g: "math" },
  { k: "riemann", el: "Άλυτα μαθηματικά (Riemann κ.ά.)", en: "Unsolved maths (Riemann and others)", q: '"Riemann hypothesis" OR "Collatz conjecture" OR "Goldbach conjecture" OR "twin prime" OR "Navier-Stokes existence"', g: "math" },
  { k: "qg", el: "Κβαντική βαρύτητα: ένωση κβαντικής και σχετικότητας", en: "Quantum gravity: uniting quantum and relativity", q: '"quantum gravity" OR "string theory" OR "loop quantum gravity"', g: "cosmos" },
  { k: "dark", el: "Σκοτεινή ύλη και σκοτεινή ενέργεια", en: "Dark matter and dark energy", q: '"dark matter" OR "dark energy" OR "Hubble tension"', g: "cosmos" },
  { k: "life", el: "Η προέλευση της ζωής", en: "The origin of life", q: '"origin of life" OR "abiogenesis" OR "RNA world"', g: "life" },
  { k: "aging", el: "Γήρανση και όρια της ανθρώπινης ζωής", en: "Ageing and the limits of human lifespan", q: '"aging" OR "ageing" OR "senescence" OR "lifespan extension"', g: "life" },
  { k: "cancer", el: "Καρκίνος: γιατί δεν τον έχουμε νικήσει", en: "Cancer: why we haven't beaten it", q: '"cancer" AND ("resistance" OR "metastasis" OR "relapse")', g: "life" },
  { k: "fusion", el: "Πυρηνική σύντηξη: καθαρή ενέργεια χωρίς τέλος", en: "Nuclear fusion: endless clean energy", q: '"nuclear fusion" OR "tokamak" OR "inertial confinement"', g: "energy" },
  { k: "climate", el: "Σημεία καμπής του κλίματος", en: "Climate tipping points", q: '"tipping point" OR "tipping points" OR "climate sensitivity"', g: "energy" },
];
const WALL = '"open problem" OR "open question" OR "remains unclear" OR "remains unknown" OR "poorly understood" OR "remains elusive" OR "fundamental limit" OR "fundamental limitation" OR "unsolved" OR "not yet understood" OR "remains a challenge" OR "major challenge"';
const KEY = process.env.OPENALEX_API_KEY ? "&api_key=" + process.env.OPENALEX_API_KEY : "";
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function oa(u) { for (let i = 0; i < 4; i++) { try { return await getJSON(u + KEY, 15000); } catch (e) { if (i === 3) throw e; await sleep(1200 * (i + 1)); } } }
let lastErr = "";
const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const A = "https://api.openalex.org/works?mailto=synapse@example.com&per_page=1&select=id";
const count = (q, from, to, extra = "") => oa(`${A}&filter=title_and_abstract.search:${encodeURIComponent(q)},from_publication_date:${from},to_publication_date:${to}${extra}`, 15000).then(j => j.meta?.count || 0);
const sentence = (abs, re) => (abs.match(/[^.!?]+[.!?]/g) || []).map(s => s.trim()).find(s => re.test(s)) || "";
const WRE = /open (problem|question)|remains? (unclear|unknown|elusive|a challenge|challenging|limited)|poorly understood|fundamental(ly)? limit|unsolved|not yet (understood|known)|challeng|limitation|unclear|unknown|elusive/i;

async function one(p) {
  const now = [day(90), day(0)], ago = [day(455), day(365)];
  const rec = await count(p.q, ...now), old = await count(p.q, ...ago), wall = await count(`(${p.q}) AND (${WALL})`, ...now);
  // added today: papers newly indexed in OpenAlex in the last day (any publication date), and how many of those name a wall
  const cnt2 = q => oa(`${A}&filter=title_and_abstract.search:${encodeURIComponent(q)},from_publication_date:${day(2)},to_publication_date:${day(0)}`).then(j => j.meta?.count || 0).catch(() => null);
  const newToday = await cnt2(p.q), newWalls = await cnt2(`(${p.q}) AND (${WALL})`);
  const [top] = await Promise.all([
    oa(`https://api.openalex.org/works?mailto=synapse@example.com&per_page=8&sort=cited_by_count:desc&select=id,doi,display_name,abstract_inverted_index,publication_date,cited_by_count,primary_location&filter=title_and_abstract.search:${encodeURIComponent(`(${p.q}) AND (${WALL})`)},from_publication_date:${day(120)},to_publication_date:${day(0)},has_abstract:true`, 15000).then(j => j.results || []).catch(() => []),
  ]);
  const growth = old ? rec / old - 1 : 0, share = rec ? wall / rec : 0;
  const mom = Math.max(0, Math.min(1, 0.5 + growth));            // 0 = halved, .5 = flat, 1 = doubled
  const ws = Math.max(0, Math.min(1, share / 0.25));             // 25% of papers naming a wall = full scale
  const pressure = Math.round(100 * (0.6 * ws + 0.4 * mom));
  const walls = top.map(w => ({ title: w.display_name, url: w.doi || w.id, venue: w.primary_location?.source?.display_name || "", date: w.publication_date, cites: w.cited_by_count || 0, limit: clip(sentence(abstractOf(w.abstract_inverted_index), WRE), 320) }))
    .filter(x => x.limit).slice(0, 2);
  return { k: p.k, g: p.g, el: p.el, en: p.en, recent: rec, yearAgo: old, growth: +growth.toFixed(3), wallShare: +share.toFixed(3), pressure, newToday, newWalls, walls };
}

module.exports = async (req, res) => {
  try {
    const part = Math.max(0, Math.min(2, +(req.query.part || 0))), PP = req.query.part == null ? P : P.slice(part * 4, part * 4 + 4);
    const out = [];
    for (let i = 0; i < PP.length; i += 2) { if (i) await sleep(900); out.push(...await Promise.all(PP.slice(i, i + 2).map(p => one(p).catch(e => { lastErr = String(e.message || e); return null; })))); }
    const ok = out.filter(Boolean);
    if (!ok.length) return res.status(502).json({ error: "openalex", detail: lastErr });
    const index = Math.round(ok.reduce((s, x) => s + x.pressure, 0) / ok.length);
    res.setHeader("Cache-Control", "s-maxage=10800, stale-while-revalidate=43200");
    res.status(200).json({ updated: new Date().toISOString(), index, problems: ok.sort((a, b) => b.pressure - a.pressure) });
  } catch (e) { res.status(502).json({ error: String(e.message || e) }); }
};
