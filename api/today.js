// "Today in science", one cached answer per day and language:
//   onthisday: science events on this date in history (Wikipedia, picked and retold by Gemini)
//   apod:      NASA's astronomy picture of the day, explained in plain words
//   launches:  the next rocket launches (The Space Devs, Launch Library 2)
// GET /api/today?lang=el|en   (Gemini is optional: without it the raw sources are returned)
const { gemini, getJSON, getText, clip, listOf, idxOf } = require("./_gemini");

const SCI = /scien|physic|chemi|biolog|medic|vaccin|disease|astronom|planet|space|satellit|rocket|moon|mars|comet|telescope|nobel|invent|discover|patent|computer|internet|mathemat|theor|element|atom|nuclear|dna|gene|fossil|dinosaur|evolution|surgery|transplant|virus|bacteri|engineer|aircraft|flight|electric|radio|television|laborator|experiment|antibiot|penicillin|robot|laser|quantum/i;
const bad = (...xs) => /[\u0400-\u04ff\u0590-\u06ff\u3040-\u9fff]|[\u0370-\u03ff\u1f00-\u1fff][a-z\u00c0-\u024f]|[a-z\u00c0-\u024f][\u0370-\u03ff\u1f00-\u1fff]/i.test(xs.join(" "));
// in Greek mode a sentence with no Greek letters was left untranslated
const notL = (L, s) => L === "Greek" && !/[\u0370-\u03ff]/.test(s || "");

async function onThisDay(mm, dd) {
  const j = await getJSON(`https://en.wikipedia.org/api/rest_v1/feed/onthisday/all/${mm}/${dd}`, 10000);
  const rows = [];
  for (const kind of ["selected", "events", "births", "deaths"]) for (const e of j[kind] || []) {
    const p = (e.pages || [])[0] || {};
    rows.push({ kind, year: e.year, text: clip(e.text, 260), title: p.normalizedtitle || p.title || "", url: p.content_urls?.desktop?.page || "", img: p.thumbnail?.source || "", desc: clip(p.description, 120) });
  }
  const seen = new Set();
  return rows.filter(r => r.year && r.text && !seen.has(r.text) && seen.add(r.text));
}
// NASA's picture of the day; its API is often slow, so the fallback is Wikimedia Commons' picture of the day
async function potd(y, mm, dd) {
  const j = await getJSON(`https://en.wikipedia.org/api/rest_v1/feed/featured/${y}/${mm}/${dd}`, 10000), im = j.image;
  if (!im) throw new Error("no potd");
  const strip = x => String(x || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { src: "wiki", date: `${y}-${mm}-${dd}`, title: strip(im.title).replace(/^File:/, "").replace(/\.[a-z]+$/i, ""), text: clip(strip(im.description?.text), 1000), img: im.thumbnail?.source || im.image?.source || "", video: "", credit: clip(strip(im.artist?.text), 80), url: im.file_page || "" };
}
async function apod(y, mm, dd) {
  const j = await getJSON(`https://api.nasa.gov/planetary/apod?api_key=${process.env.NASA_API_KEY || "DEMO_KEY"}&thumbs=true`, 12000).catch(e => (console.log("apod api", String(e)), null));
  if (!j || (!j.url && !j.hdurl)) return potd(y, mm, dd);
  return { src: "nasa", url: "https://apod.nasa.gov/apod/astropix.html", date: j.date, title: j.title || "", text: clip(j.explanation, 1400), img: j.media_type === "image" ? (j.url || j.hdurl) : (j.thumbnail_url || ""), video: j.media_type === "video" ? j.url : "", credit: clip(j.copyright, 80) };
}
async function launches() {
  const j = await getJSON("https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=8&hide_recent_previous=true", 10000);
  return (j.results || []).filter(x => x.net).slice(0, 6).map(x => ({
    name: x.name || "", net: x.net, status: x.status?.abbrev || "", agency: x.launch_service_provider?.name || "", rocket: x.rocket?.configuration?.name || "",
    mission: x.mission?.name || "", about: clip(x.mission?.description, 400), where: x.pad?.location?.name || "", img: x.image || "",
  }));
}

const mem = new Map();
module.exports = async (req, res) => {
  const lang = req.query?.lang === "en" ? "en" : "el", L = lang === "el" ? "Greek" : "English";
  const now = new Date(), mm = String(now.getUTCMonth() + 1).padStart(2, "0"), dd = String(now.getUTCDate()).padStart(2, "0");
  const ck = `${now.toISOString().slice(0, 10)}|${lang}`;
  if (mem.has(ck)) { res.setHeader("Cache-Control", "s-maxage=21600, stale-while-revalidate=3600"); return res.status(200).json(mem.get(ck)); }
  const [otd, pic, lch] = await Promise.all([onThisDay(mm, dd).catch(e => (console.log("otd", String(e)), [])), apod(now.getUTCFullYear(), mm, dd).catch(e => (console.log("apod", String(e)), null)), launches().catch(e => (console.log("launches", String(e)), []))]);
  const cand = otd.filter(r => SCI.test(r.text + " " + r.desc)).slice(0, 40);
  const pool = cand.length >= 4 ? cand : otd.slice(0, 60);
  let body = { date: `${mm}-${dd}`, ai: false, onthisday: cand.slice(0, 5).map(r => ({ ...r, story: r.text })), apod: pic, launches: lch };
  const key = process.env.GEMINI_API_KEY;
  if (key && (pool.length || pic || lch.length)) try {
    const g = await gemini(`You write a short "today in science" page for curious non-experts, in ${L}. Plain, vivid, accurate. Use only the facts given.

A) Events that happened on this date (from Wikipedia):
${pool.map((r, i) => `#${i} ${r.year} [${r.kind}] ${r.text}${r.desc ? " (" + r.desc + ")" : ""}`).join("\n")}

B) Picture of the day: ${pic ? `"${pic.title}": ${pic.text}` : "none"}

C) Upcoming rocket launches:
${lch.map((x, i) => `#${i} ${x.name} by ${x.agency}: ${x.about || x.mission}`).join("\n") || "none"}

Pick the 5 most interesting events in science, medicine, technology, space or mathematics from A (skip wars, politics, sport, celebrities; births/deaths only of scientists, inventors, doctors). For each write a headline (max 9 words) and 1-2 sentences on why it mattered. Write everything in ${L}: translate place names and common words; keep only the names of people and spacecraft in Latin letters exactly as written.
Reply as JSON: {"onthisday":[{"i":0,"headline":"","story":""}],"apod":{"title":"","text":"2-3 short sentences: what we see and why it is interesting"},"launches":[{"i":0,"about":"1 short sentence: what this mission is for"}]} with one launches entry for EVERY launch in C`, key, { budget: 35000, maxTokens: 3000 });
    const used = new Set();
    const picks = listOf(g, "onthisday").map((x, n) => ({ x, i: idxOf(x, n) })).filter(({ x, i }) => pool[i] && x.headline && !bad(x.headline, x.story || "") && !notL(L, x.headline) && !notL(L, x.story) && !used.has(i) && used.add(i)).slice(0, 5)
      .map(({ x, i }) => ({ ...pool[i], headline: clip(x.headline, 120), story: clip(x.story, 400) }));
    if (picks.length) body.onthisday = picks.sort((a, b) => a.year - b.year);
    if (pic && g.apod?.text && !bad(g.apod.title || "", g.apod.text) && !notL(L, g.apod.text)) body.apod = { ...pic, title_l: clip(g.apod.title, 140), text_l: clip(g.apod.text, 600) };
    const la = listOf(g, "launches");
    body.launches = lch.map((x, n) => { const y = la.find(z => idxOf(z, -1) === n); return y && y.about && !bad(y.about) && !notL(L, y.about) ? { ...x, about_l: clip(y.about, 250) } : x; });
    body.ai = true;
  } catch (e) { console.log("today gemini", String(e)); }
  const okAll = body.ai || !key;
  if (okAll && (body.onthisday.length || body.apod)) { if (mem.size > 20) mem.clear(); mem.set(ck, body); }
  res.setHeader("Cache-Control", okAll ? "s-maxage=21600, stale-while-revalidate=3600" : "s-maxage=600");
  res.status(200).json(body);
};
