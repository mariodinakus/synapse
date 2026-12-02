// Plain-language explanation of one paper, written by Claude from the title and abstract.
// Needs the ANTHROPIC_API_KEY environment variable in the Vercel project.
const sdk = require("@anthropic-ai/sdk");
const Anthropic = sdk.default || sdk;

const LANG = { el: "Greek (natural, everyday Modern Greek)", en: "English" };

const SCHEMA = {
  type: "object",
  properties: {
    simple: { type: "string", description: "What the study did and found, in 3-4 short sentences a curious 15-year-old understands. No jargon; if a technical word is unavoidable, explain it in the same sentence." },
    why: { type: "string", description: "Why it matters: who could benefit or what could change, in 1-2 sentences. Realistic, no hype." },
    analogy: { type: "string", description: "One everyday analogy that makes the core idea click." },
    caution: { type: "string", description: "One sentence on what this result does NOT show yet (e.g. only in mice, small sample, preprint, simulation only, early stage)." },
  },
  required: ["simple", "why", "analogy", "caution"],
  additionalProperties: false,
};

const SYSTEM = `You are a science journalist who explains new research papers to the general public.
You only have the paper's title and abstract. Base every statement on them: do not invent numbers, methods or results, and do not overstate certainty. If the abstract is vague, say so plainly.
Write short, warm, concrete sentences. Return only the requested fields.`;

let client;
const hits = new Map(); // light per-instance rate limit

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: "not_configured" });

  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0] || "?";
  const now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 60000);
  if (h.length >= 20) return res.status(429).json({ error: "rate_limited" });
  hits.set(ip, [...h, now]);

  const { title = "", abstract = "", venue = "", lang = "el" } = req.body || {};
  if (!title || String(title).length > 600 || String(abstract).length > 12000) return res.status(400).json({ error: "bad_input" });

  client = client || new Anthropic();
  try {
    const msg = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{
        role: "user",
        content: `Write in ${LANG[lang] || LANG.en}.\n\nTitle: ${title}\nPublished in: ${venue || "unknown"}\n\nAbstract:\n${abstract || "(no abstract available)"}`,
      }],
    });
    if (msg.stop_reason === "refusal") return res.status(422).json({ error: "refused" });
    const text = msg.content.filter(b => b.type === "text").map(b => b.text).join("");
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(JSON.parse(text));
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return res.status(429).json({ error: "rate_limited" });
    if (e instanceof Anthropic.AuthenticationError) return res.status(503).json({ error: "not_configured" });
    if (e instanceof Anthropic.APIError) return res.status(502).json({ error: "api_error", status: e.status });
    return res.status(500).json({ error: "server_error" });
  }
};
