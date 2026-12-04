// Streams open-access PDFs to the in-app reader in small byte ranges (Vercel replies are capped at ~4.5 MB,
// so big PDFs are read piece by piece). ?info=1 → {url,total,ranges}; ?from=&to= → those bytes; ?whole=1 → small files.
const MAX = 4 * 1024 * 1024;
const bad = h => /^(localhost|.*\.local|.*\.internal)$/i.test(h) || /^[\d.]+$/.test(h) || h.includes(":");
module.exports = async (req, res) => {
  try {
    const target = new URL(req.query.url || "");
    if (target.protocol !== "https:" || bad(target.hostname)) return res.status(400).json({ error: "bad url" });
    const H = { "User-Agent": "Mozilla/5.0 (SYNAPSE reader)", Accept: "application/pdf,*/*" };
    if (req.query.info) {
      const r = await fetch(target, { headers: { ...H, Range: "bytes=0-1023" }, redirect: "follow" });
      const buf = Buffer.from(await r.arrayBuffer()).subarray(0, 1024);
      if (!buf.subarray(0, 1024).toString("latin1").includes("%PDF")) return res.status(415).json({ error: "not a pdf" });
      const cr = r.headers.get("content-range"), total = cr ? +cr.split("/")[1] : +(r.headers.get("content-length") || 0);
      res.setHeader("Cache-Control", "s-maxage=3600");
      return res.status(200).json({ url: r.url, total, ranges: r.status === 206 && total > 0 });
    }
    if (req.query.whole) {
      const r = await fetch(target, { headers: H });
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length > MAX) return res.status(413).json({ error: "too big" });
      res.setHeader("Content-Type", "application/pdf"); res.setHeader("Cache-Control", "s-maxage=3600");
      return res.status(200).send(b);
    }
    const from = Math.max(0, +req.query.from || 0), to = Math.min(+req.query.to || 0, from + MAX - 1);
    if (!(to >= from)) return res.status(400).json({ error: "bad range" });
    const r = await fetch(target, { headers: { ...H, Range: `bytes=${from}-${to}` } });
    if (r.status !== 206) return res.status(416).json({ error: "no ranges" });
    res.setHeader("Content-Type", "application/octet-stream"); res.setHeader("Cache-Control", "s-maxage=86400");
    res.status(200).send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.status(502).json({ error: String(e.message || e) }); }
};
