// SYNAPSE background check (Android). Runs in Capacitor Background Runner, outside the web view.
// The web app sends the followed fields and language with the "config" event; the OS wakes "check"
// every few hours and we notify at most twice a day when there are papers the user hasn't seen.
const GAP = 9 * 3600 * 1000; // at most ~2 notifications per day

function kv(k, d) { try { const v = CapacitorKV.get(k); return v && v.value ? JSON.parse(v.value) : d; } catch (e) { return d; } }
function put(k, v) { CapacitorKV.set(k, JSON.stringify(v)); }

async function el(text) {
  try {
    const r = await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=el&dt=t&q=" + encodeURIComponent(text));
    const j = await r.json();
    return (j[0] || []).map(x => x[0]).join("") || text;
  } catch (e) { return text; }
}

addEventListener("config", (resolve, reject, args) => {
  try { put("cfg", args || {}); resolve(); } catch (e) { reject(e); }
});

addEventListener("notify", (resolve, reject, args) => {
  try {
    CapacitorNotifications.schedule([{ id: Math.floor(Math.random() * 2e9), title: args.title || "SYNAPSE", body: args.body || "", autoCancel: true }]);
    resolve();
  } catch (e) { reject(e); }
});

addEventListener("check", async (resolve, reject, args) => {
  try {
    const cfg = kv("cfg", null);
    if (!cfg || !cfg.on) { resolve(); return; }
    const now = Date.now();
    if (now - kv("last", 0) < GAP) { resolve(); return; }
    const since = new Date(now - 2 * 864e5).toISOString().slice(0, 10);
    const base = "https://api.openalex.org/works?sort=publication_date:desc&per_page=30&select=id,title,primary_topic&filter=from_publication_date:" + since + ",has_abstract:true,type:article|preprint|review";
    const urls = [];
    const bt = cfg.issn ? ",primary_location.source.issn:" + cfg.issn : "";
    if (cfg.oa) urls.push(base + ",primary_topic.field.id:" + cfg.oa.split("|").map(x => "fields/" + x).join("|") + bt);
    if (cfg.au && cfg.au.length) urls.push(base + ",authorships.author.id:" + cfg.au.join("|"));
    if (cfg.kw && cfg.kw.length) urls.push(base + bt + "&search=" + encodeURIComponent(cfg.kw.map(k => '"' + k + '"').join(" OR ")));
    let results = [];
    for (const u of urls) { try { const j = await (await fetch(u)).json(); results = results.concat(j.results || []); } catch (e) {} }
    const seen = kv("seen", []), ids = {};
    const fresh = results.filter(w => w.title && seen.indexOf(w.id) < 0 && !ids[w.id] && (ids[w.id] = 1));
    put("seen", seen.concat(fresh.map(w => w.id)).slice(-1200));
    if (!fresh.length || !seen.length) { resolve(); return; }
    const gr = cfg.lang === "el";
    const n = fresh.length >= 30 ? "30+" : String(fresh.length);
    let first = fresh[0].title, topic = (fresh[0].primary_topic && fresh[0].primary_topic.display_name) || "";
    if (gr) { first = await el(first); if (topic) topic = await el(topic); }
    CapacitorNotifications.schedule([{
      id: Math.floor(now / 1000) % 2000000000,
      title: cfg.issn ? (gr ? "🚀 Μεγάλο νέο στις επιστήμες σου" : "🚀 Big news in your sciences") : gr ? n + " νέες δημοσιεύσεις για σένα" : n + " new papers for you",
      body: (topic ? topic + ": " : "") + first,
      autoCancel: true
    }]);
    put("last", now);
    resolve();
  } catch (e) { reject(e); }
});
