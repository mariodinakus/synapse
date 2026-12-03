// Shared Gemini helper (free tier). Files starting with "_" are not turned into endpoints by Vercel.
const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

// model names change over time: ask Google which "flash" text models exist now and use the newest ones
let found = null;
async function models(key) {
  if (found) return found;
  const env = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : [];
  try {
    const r = await fetch(`${BASE}?pageSize=200`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    const ver = n => parseFloat((n.match(/gemini-(\d+(\.\d+)?)/) || [])[1] || 0);
    const list = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map(m => m.name.replace(/^models\//, ""))
      .filter(n => /^gemini-.*flash/.test(n) && !/image|tts|audio|live|vision|thinking|exp|embedding|omni|latest/.test(n))
      .sort((a, b) => ver(b) - ver(a) || /lite/.test(a) - /lite/.test(b) || /preview/.test(a) - /preview/.test(b));
    console.log("gemini models:", r.status, list.join(", "));
    // lite models first: on the free tier they are faster and far less often busy
    const lite = list.filter(n => /lite/.test(n)), full = list.filter(n => !/lite/.test(n));
    found = [...new Set([...env, "gemini-flash-lite-latest", ...lite.slice(0, 3), "gemini-flash-latest", ...full.slice(0, 2)])];
  } catch { found = [...env, "gemini-flash-lite-latest", "gemini-flash-latest"]; }
  return found;
}

// one JSON answer from the first model that gives one; throws with .status 429 (limit/busy) or 502
// full: try the stronger (non-lite) models first; for rare, cached jobs where quality matters more than speed
async function gemini(text, key, { budget = 45000, maxTokens = 4096, full = false } = {}) {
  let last = ""; const t0 = Date.now(), ms = await models(key);
  // full: two stronger models first, each with a short timeout (on the free tier they are often busy), then the lite ones
  const strong = ms.filter(m => !/lite/.test(m)), lite = ms.filter(m => /lite/.test(m));
  const order = full ? [...strong.slice(0, 2), ...lite, ...strong.slice(2)] : ms;
  for (const m of order) {
    if (Date.now() - t0 > budget) break; // stay well inside the function time limit
    let r;
    try {
      r = await fetch(`${BASE}/${m}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.4, maxOutputTokens: maxTokens } }),
        signal: AbortSignal.timeout(Math.min(full && !/lite/.test(m) ? 12000 : 20000, Math.max(5000, budget - (Date.now() - t0)))),
      });
    } catch (e) { console.log("gemini", m, "timeout/error", String(e)); last = 504; continue; }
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

// small fetch helpers for the other free APIs
const UA = { "User-Agent": "SYNAPSE (science feed; +https://synapse-pi-one-50.vercel.app)" };
async function getJSON(u, ms = 12000) { const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(u.split("?")[0] + " " + r.status); return r.json(); }
async function getText(u, ms = 12000) { const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(u.split("?")[0] + " " + r.status); return r.text(); }
const abstractOf = inv => { if (!inv) return ""; const ws = []; for (const [k, v] of Object.entries(inv)) v.forEach(i => ws[i] = k); return ws.join(" "); };
// the list in a JSON answer, whatever key the model put it under; and an item's index (0, "0", "#0")
const listOf = (j, ...keys) => Array.isArray(j) ? j : (keys.map(k => j && j[k]).find(Array.isArray) || Object.values(j || {}).find(Array.isArray) || []);
const idxOf = (x, n) => { const v = parseInt(String(x?.i ?? x?.index ?? x?.id ?? n).replace(/[^\d]/g, ""), 10); return Number.isFinite(v) ? v : n; };
const clip = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

module.exports = { gemini, getJSON, getText, abstractOf, clip, listOf, idxOf };
