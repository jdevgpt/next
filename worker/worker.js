// NEXT · relé de noticias para Cloudflare Workers (plan gratuito).
// Lee las búsquedas de feeds.json del repositorio, consulta Google News
// y devuelve la sección pedida (?s=extremadura, ?s=almendralejo…) en JSON, con permiso CORS para la web.
const CONFIG = 'https://raw.githubusercontent.com/jdevgpt/next/main/feeds.json';
const TTL = 15 * 60; // segundos que se guarda la respuesta

const gnews = q => 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=es&gl=ES&ceid=ES:es';
const decode = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
const tag = (x, t) => { const m = x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? decode(m[1]) : ''; };

function parse(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => {
    const source = tag(it, 'source');
    const su = (it.match(/<source[^>]*url="([^"]*)"/) || [])[1] || '';
    let title = tag(it, 'title');
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    const d = new Date(tag(it, 'pubDate'));
    return { title, link: tag(it, 'link'), source, sourceUrl: su, date: isNaN(d) ? '' : d.toISOString() };
  });
}

async function build(key) {
  const cfg = await (await fetch(CONFIG, { cf: { cacheTtl: 300 } })).json();
  const sec = cfg.news[key];
  if (!sec) return null;
  const res = await Promise.allSettled(sec.queries.map(q => fetch(gnews(q), { headers: { 'User-Agent': 'NEXT-news-relay/1.0 (github.com/jdevgpt/next)' } }).then(r => r.ok ? r.text() : Promise.reject(r.status)).then(parse)));
  const seen = new Set(), rx = sec.exclude ? new RegExp(sec.exclude, 'i') : null;
  const items = res.filter(r => r.status === 'fulfilled').flatMap(r => r.value)
    .filter(i => i.title && !(rx && rx.test(i.title)) && !seen.has(i.title.toLowerCase()) && seen.add(i.title.toLowerCase()))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 60);
  return { updated: new Date().toISOString(), items };
}

export default {
  async fetch(request, env, ctx) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8' };
    const s = new URL(request.url).searchParams.get('s') || '';
    if (!/^[a-z]+$/.test(s)) return new Response('{"error":"falta ?s=seccion"}', { status: 400, headers: cors });
    const cache = caches.default, key = new Request(new URL('/?s=' + s, request.url).toString());
    let resp = await cache.match(key);
    if (!resp) {
      const data = await build(s);
      if (!data) return new Response('{"error":"sección desconocida"}', { status: 404, headers: cors });
      resp = new Response(JSON.stringify(data), { headers: { ...cors, 'Cache-Control': `public, max-age=${TTL}` } });
      ctx.waitUntil(cache.put(key, resp.clone()));
    }
    return resp;
  },
};
