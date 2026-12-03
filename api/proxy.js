// Server-side proxy: for sources that do not allow browser CORS (arXiv, bioRxiv/medRxiv), and as a fallback for
// OpenAlex, Semantic Scholar, Crossref and OSF when a direct call fails or is rate-limited. Good responses are cached for 10 minutes.
// Optional: set OPENALEX_API_KEY in the Vercel project (a free key from openalex.org/settings/api) for a larger budget.
const ALLOWED = ["export.arxiv.org", "arxiv.org", "api.biorxiv.org", "api.openalex.org", "www.ebi.ac.uk", "api.semanticscholar.org", "api.crossref.org", "api.osf.io", "hn.algolia.com", "huggingface.co", "earthquake.usgs.gov", "services.swpc.noaa.gov", "api.wheretheiss.at", "apod.nasa.gov"];

module.exports = async (req, res) => {
  try {
    const target = new URL(req.query.url || "");
    if (target.protocol !== "https:" || !ALLOWED.includes(target.hostname)) {
      res.status(400).json({ error: "Host not allowed" });
      return;
    }
    if (target.hostname === "api.openalex.org" && process.env.OPENALEX_API_KEY) target.searchParams.set("api_key", process.env.OPENALEX_API_KEY);
    const r = await fetch(target, { headers: { "User-Agent": "SYNAPSE/1.0 (science feed)" } });
    const body = await r.text();
    res.setHeader("Content-Type", r.headers.get("content-type") || "text/plain");
    // cache good answers only: a busy or blocked reply must not stick for everyone
    res.setHeader("Cache-Control", r.ok ? "s-maxage=600, stale-while-revalidate=1800" : "no-store");
    res.status(r.status).send(body);
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
};
