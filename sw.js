// Keeps the app shell available offline; all data requests go straight to the network.
// When SYNAPSE is installed (Chrome: "Add to home screen") it also checks for new papers every few hours
// in the background (Periodic Background Sync) and shows a notification, at most about twice a day.
const C = "synapse-v3";
self.addEventListener("install", e => { e.waitUntil(caches.open(C).then(c => c.addAll(["/", "/manifest.webmanifest", "/icon-192.png"]))); self.skipWaiting(); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C && k !== "synapse-cfg").map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});

// tapping a notification opens (or focuses) SYNAPSE on the notifications list
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/#notifs";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(ws => {
    const w = ws.find(x => new URL(x.url).origin === location.origin);
    if (w) { w.postMessage({ open: "notifs" }); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});

const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
async function check() {
  const cache = await caches.open("synapse-cfg");
  const r = await cache.match("/__cfg"); if (!r) return;
  const cfg = await r.json();
  if (!cfg.on || Date.now() - (cfg.last || 0) < 9 * 36e5) return;
  const base = `https://api.openalex.org/works?filter=from_publication_date:${day(2)},to_publication_date:${day(0)},has_abstract:true,type:article|preprint|review`, tail = "&sort=publication_date:desc&per_page=25&select=id,doi,display_name,primary_topic&mailto=synapse@example.com", urls = [];
  const bt = cfg.issn ? ",primary_location.source.issn:" + cfg.issn : "";
  if (cfg.oa) urls.push(base + ",primary_topic.field.id:" + cfg.oa.split("|").map(x => "fields/" + x).join("|") + bt + tail);
  if (cfg.au && cfg.au.length) urls.push(base + ",authorships.author.id:" + cfg.au.join("|") + tail);
  if (cfg.kw && cfg.kw.length) urls.push(base + bt + tail + "&search=" + encodeURIComponent(cfg.kw.map(k => `"${k}"`).join(" OR ")));
  let got = [];
  for (const u of urls) { try { got = got.concat((await (await fetch(u)).json()).results || []); } catch (e) {} }
  // watched papers: new studies that cite them
  const wt = cfg.wt || [], cit = [];
  for (let i = 0; i < wt.length; i += 40) {
    const ch = wt.slice(i, i + 40);
    try {
      const j = await (await fetch(`https://api.openalex.org/works?filter=cites:${ch.map(w => w.oa).join("|")},from_created_date:${day(14)}&sort=created_date:desc&per_page=25&select=id,doi,display_name,created_date,referenced_works&mailto=synapse@example.com`)).json();
      (j.results || []).forEach(r => { const refs = new Set((r.referenced_works || []).map(u => u.split("/").pop())), w = ch.find(w => refs.has(w.oa) && (r.created_date || "") >= w.since); if (w) cit.push({ ...r, of: w.title }); });
    } catch (e) {}
  }
  const seen = new Set(cfg.seen || []), ids = new Set();
  const cfresh = cit.filter(w => !seen.has(w.id) && !ids.has(w.id) && ids.add(w.id));
  if (cfresh.length) {
    cfresh.forEach(w => seen.add(w.id));
    const gr = cfg.lang === "el";
    await self.registration.showNotification(gr ? `🛰️ ${cfresh.length} νέα αναφορά σε μελέτη που παρακολουθείς` : `🛰️ ${cfresh.length} new citation${cfresh.length > 1 ? "s" : ""} of a paper you watch`, { body: `${cfresh[0].of}\n↩ ${cfresh[0].display_name}`, tag: "synapse-cites", icon: "/icon-192.png", badge: "/icon-192.png", data: { url: "/#notifs" } });
  }
  const fresh = got.filter(w => w.display_name && !seen.has(w.doi || w.id) && !seen.has(w.id) && !ids.has(w.id) && ids.add(w.id));
  cfg.seen = [...seen, ...fresh.map(w => w.doi || w.id)].slice(-400);
  if (fresh.length) {
    const gr = cfg.lang === "el", n = fresh.length >= 25 ? "25+" : fresh.length, w = fresh[0];
    let title = w.display_name, topic = (w.primary_topic && w.primary_topic.display_name) || "";
    if (gr) try {
      const tr = async x => { const j = await (await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=el&dt=t&q=" + encodeURIComponent(x))).json(); return (j[0] || []).map(y => y[0]).join("") || x; };
      title = await tr(title); if (topic) topic = await tr(topic);
    } catch (e) {}
    await self.registration.showNotification(cfg.issn ? (gr ? "🚀 Μεγάλο νέο στις επιστήμες σου" : "🚀 Big news in your sciences") : gr ? `${n} νέες δημοσιεύσεις για σένα` : `${n} new papers for you`, { body: (topic ? topic + ": " : "") + title, tag: "synapse", icon: "/icon-192.png", badge: "/icon-192.png", data: { url: "/#notifs" } });
    cfg.last = Date.now();
  }
  await cache.put("/__cfg", new Response(JSON.stringify(cfg)));
}
self.addEventListener("periodicsync", e => { if (e.tag === "synapse-check") e.waitUntil(check()); });
