// AI explanations with Google's Gemini API (free tier). The key lives only in the Vercel project
// as GEMINI_API_KEY and is never sent to the browser. Without a key, or when the free daily limit
// is used up, this answers 503 and the app falls back to its built-in explanations.
const { gemini } = require("./_gemini");
const ALLOWED_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*vercel\.app$|^https?:\/\/localhost(:\d+)?$|^capacitor:\/\/localhost$/;
const cache = new Map();

const clip = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

function prompt(task, p, lang) {
  const L = lang === "el" ? "Greek" : "English";
  const paper = `Title: ${p.title}\nJournal/server: ${p.venue}\nDate: ${p.date}\nAbstract: ${p.abstract}`;
  if (task === "askpdf")
    return `You help a reader understand a scientific paper. Answer the question in ${L}, in 2-6 short plain sentences, using only the full text below (it may be cut off). Mention the section or page when it helps. If the text does not answer it, say so honestly.\n\nTitle: ${p.title}\nFull text:\n${p.abstract}\n\nQuestion: ${p.q}\n\nReply as JSON: {"answer": "..."}`;
  if (task === "ask")
    return `You help a curious non-expert understand a scientific paper. Answer the reader's question in ${L}, in 2-5 short plain sentences, using only what the abstract below says. If the abstract does not answer it, say so honestly and say what would be needed to know. No jargon; explain any technical word you must use.\n\n${paper}\n\nQuestion: ${p.q}\n\nReply as JSON: {"answer": "..."}`;
  if (task === "levels")
    return `Explain the main finding of this scientific paper three times, in ${L}, for three readers. Be accurate: only use what the abstract says.\n\n${paper}\n\nReply as JSON: {"kid":"for a 9-year-old: 2-3 very simple sentences with an everyday comparison","teen":"for a high-school student: 3-4 sentences, explain any scientific word","student":"for a university student: 3-5 sentences with the method, the key result and its limits, using the proper terms"}`;
  return `Explain this scientific paper to a curious teenager, in ${L}. Use plain everyday words, short sentences, no jargon (explain any technical term in a few words). Be accurate: only use what the abstract says, do not invent numbers or claims.\n\n${paper}\n\nReply as JSON with these keys, each 1-3 short sentences:\n{"simple": "what they studied and what they found, in plain words", "why": "why it matters for people or for science", "analogy": "an everyday comparison that makes the idea click", "caution": "what we still don't know or why to be careful (small sample, animals, early preprint, etc.)", "next": "what this study did not do yet and what should happen next before we can rely on it or use it (e.g. test in people, a bigger or longer study, independent repetition, approval); 1-2 sentences, only from what the abstract implies"}`;
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(503).json({ error: "no-key" });
  if (req.method === "GET" && req.query && req.query.check) {
    // health check: one tiny call, answer cached at the edge for 10 minutes so it cannot use up the free limit
    try { const j = await gemini('Reply as JSON: {"ok": true}', key); res.setHeader("Cache-Control", "s-maxage=600"); return res.status(200).json({ ok: !!j.ok }); }
    catch (e) { return res.status(502).json({ ok: false, error: String(e.message || e) }); }
  }
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const origin = req.headers.origin || "";
  if (origin && !ALLOWED_ORIGIN.test(origin)) return res.status(403).json({ error: "origin" });
  try {
    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const task = ["ask", "askpdf", "levels"].includes(b.task) ? b.task : "explain", lang = b.lang === "el" ? "el" : "en";
    const p = { title: clip(b.title, 400), venue: clip(b.venue, 200), date: clip(b.date, 20), abstract: clip(b.abstract, b.task === "askpdf" ? 40000 : 5000), q: clip(b.q, 300) };
    if (!p.title || (!p.abstract && task === "explain") || ((task === "ask" || task === "askpdf") && !p.q)) return res.status(400).json({ error: "missing" });
    const ck = JSON.stringify([task, lang, p.title, p.q]);
    if (cache.has(ck)) return res.status(200).json(cache.get(ck));
    const out = await gemini(prompt(task, p, lang), key);
    if (cache.size > 500) cache.clear();
    cache.set(ck, out);
    res.status(200).json(out);
  } catch (e) {
    // 429 = free daily/minute limit reached; the app then uses its own explanation
    res.status(e.status === 429 ? 503 : 502).json({ error: String(e.message || e) });
  }
};
