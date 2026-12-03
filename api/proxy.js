// Server-side proxy for sources that don't allow browser CORS (arXiv, bioRxiv/medRxiv).
const ALLOWED = ["export.arxiv.org", "arxiv.org", "api.biorxiv.org", "api.openalex.org", "www.ebi.ac.uk"];

module.exports = async (req, res) => {
  try {
    const target = new URL(req.query.url || "");
    if (target.protocol !== "https:" || !ALLOWED.includes(target.hostname)) {
      res.status(400).json({ error: "Host not allowed" });
      return;
    }
    const r = await fetch(target, { headers: { "User-Agent": "SYNAPSE/1.0 (science feed)" } });
    const body = await r.text();
    res.setHeader("Content-Type", r.headers.get("content-type") || "text/plain");
    res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=1800");
    res.status(r.status).send(body);
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
};
