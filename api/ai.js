// AI explanations with Google's Gemini API (free tier). The key lives only in the Vercel project
// as GEMINI_API_KEY and is never sent to the browser. Without a key, or when the free daily limit
// is used up, this answers 503 and the app falls back to its built-in explanations.
const MODELS = (process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : []).concat(["gemini-flash-lite-latest", "gemini-flash-latest"]);
const ALLOWED_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*vercel\.app$|^https?:\/\/localhost(:\d+)?$|^capacitor:\/\/localhost$/;
const cache = new Map();

const clip = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

function prompt(task, p, lang) {
  const L = lang === "el" ? "Greek" : "English";
  const paper = `Title: ${p.title}\nJournal/server: ${p.venue}\nDate: ${p.date}\nAbstract: ${p.abstract}`;
  if (task === "ask")
    return `You help a curious non-expert understand a scientific paper. Answer the reader's question in ${L}, in 2-5 short plain sentences, using only what the abstract below says. If the abstract does not answer it, say so honestly and say what would be needed to know. No jargon; explain any technical word you must use.\n\n${paper}\n\nQuestion: ${p.q}\n\nReply as JSON: {"answer": "..."}`;
  return `Explain this scientific paper to a curious teenager, in ${L}. Use plain everyday words, short sentences, no jargon (explain any technical term in a few words). Be accurate: only use what the abstract says, do not invent numbers or claims.\n\n${paper}\n\nReply as JSON with these keys, each 1-3 short sentences:\n{"simple": "what they studied and what they found, in plain words", "why": "why it matters for people or for science", "analogy": "an everyday comparison that makes the idea click", "caution": "what we still don't know or why to be careful (small sample, animals, early preprint, etc.)"}`;
}

// model names change over time: ask Google which "flash" text models exist now and use the newest ones
let found = null;
async function models(key) {
  if (found) return found;
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    const ver = n => parseFloat((n.match(/gemini-(\d+(\.\d+)?)/) || [])[1] || 0);
    const list = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map(m => m.name.replace(/^models\//, ""))
      .filter(n => /^gemini-.*flash/.test(n) && !/image|tts|audio|live|vision|thinking|exp|embedding|omni|latest/.test(n))
      .sort((a, b) => ver(b) - ver(a) || /lite/.test(a) - /lite/.test(b) || /preview/.test(a) - /preview/.test(b));
    console.log("gemini models:", r.status, list.join(", "));
    // lite models first: on the free tier they are faster and far less often busy, and plenty for plain-words explanations
    const lite = list.filter(n => /lite/.test(n)), full = list.filter(n => !/lite/.test(n));
    found = [...new Set([...(process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : []), "gemini-flash-lite-latest", ...lite.slice(0, 3), "gemini-flash-latest", ...full.slice(0, 2)])];
  } catch { found = MODELS; }
  return found;
}

async function gemini(text, key) {
  let last = "";const t0 = Date.now();
  for (const m of await models(key)) {
    if (Date.now() - t0 > 45000) break; // stay well inside the function time limit
    let r;
    try { r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.4, maxOutputTokens: 4096 } }),
      signal: AbortSignal.timeout(14000),
    }); } catch (e) { console.log("gemini", m, "timeout/error", String(e)); last = 504; continue; }
    console.log("gemini", m, r.status, Date.now() - t0 + "ms");
    // model not available (404/400), busy (503/500) or its free limit used up (429): try the next model
    if (!r.ok) { last = r.status; if ([400, 404, 429, 500, 503].includes(r.status)) continue; const e = new Error(`gemini ${r.status}`); e.status = r.status; throw e; }
    const j = await r.json();
    const out = (j.candidates?.[0]?.content?.parts || []).filter(x => !x.thought).map(x => x.text || "").join("");
    try { return JSON.parse(out.replace(/^```(json)?|```$/g, "").trim()); }
    catch { console.log("gemini", m, "bad json", j.candidates?.[0]?.finishReason, out.slice(0, 120)); last = 502; continue; }
  }
  const e = new Error("gemini " + last); e.status = last === 429 || last === 503 ? 429 : 502; throw e;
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
    const task = b.task === "ask" ? "ask" : "explain", lang = b.lang === "el" ? "el" : "en";
    const p = { title: clip(b.title, 400), venue: clip(b.venue, 200), date: clip(b.date, 20), abstract: clip(b.abstract, 5000), q: clip(b.q, 300) };
    if (!p.title || (!p.abstract && task === "explain") || (task === "ask" && !p.q)) return res.status(400).json({ error: "missing" });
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
