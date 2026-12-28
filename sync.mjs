// Refreshes data/live.json and data/history.json. Runs every 2 days from .github/workflows/sync.yml.
// Always works, no keys:  ORCID (works + peer reviews), Crossref (new papers), Google News, Google Books.
// Optional repository secrets: SERPAPI_KEY (Google Scholar), SCOPUS_API_KEY (Scopus), GOOGLE_API_KEY (Books quota).
// Every source is independent: if one fails, its last good figures stay on the site.
import { readFileSync, writeFileSync } from 'node:fs';

const ORCID = '0000-0002-6162-8200', SCHOLAR = '5kZO4MoAAAAJ', SCOPUS = '57202995656';
const NAMES = ['Atul Kathole', 'Dr. Atul Kathole', 'Dr. Atul B. Kathole', 'Atul B. Kathole', 'Atul Baliram Kathole'];
const read = (f, d) => { try { return JSON.parse(readFileSync(new URL('./data/' + f, import.meta.url), 'utf8')); } catch { return d; } };
const write = (f, o) => writeFileSync(new URL('./data/' + f, import.meta.url), JSON.stringify(o, null, 1) + '\n');
const today = new Date().toISOString().slice(0, 10);
const live = read('live.json', {}), prof = read('profiles.json', {}), history = read('history.json', []);
live.sources ||= {}; live.issn ||= {};

async function get(url, headers = {}, text = false) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'academic-website-sync/2', ...headers } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return text ? r.text() : r.json();
}
const key = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
const clean = s => String(s || '').replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const isMe = p => {
  const f = (p.family || '').trim(), g = (p.given || '').trim();
  return (/^kathole$/i.test(f) && /^(atul\b|a\.?\s*b\b|a\.?$)/i.test(g)) || (/^b\.?\s*kathole$/i.test(f) && /^a/i.test(g));
};

async function orcidWorks() {
  const j = await get(`https://pub.orcid.org/v3.0/${ORCID}/works`, { accept: 'application/json' });
  const list = (j.group || []).map(g => {
    const w = g['work-summary'][0], ids = (w['external-ids'] || {})['external-id'] || [];
    const doi = (ids.find(x => x['external-id-type'] === 'doi') || {})['external-id-value'];
    return { t: clean(w.title?.title?.value), v: clean(w['journal-title']?.value), y: +(w['publication-date']?.year?.value || 0), type: w.type,
      url: doi ? 'https://doi.org/' + doi.replace(/^https?:\/\/(dx\.)?doi\.org\//, '') : w.url?.value };
  }).filter(w => w.t);
  if (!list.length) throw new Error('no works returned');
  return list;
}

async function journalName(id) {
  if (live.issn[id]) return live.issn[id];
  const issn = (id.match(/issn:\s*([\dXx]{4}-?[\dXx]{4})/) || [])[1];
  if (!issn) return null;
  try { const j = await get(`https://api.crossref.org/journals/${issn}`); return (live.issn[id] = j.message.title); } catch { return null; }
}
const jkey = s => s.toLowerCase().replace(/&amp;|&|\band\b/g, '').replace(/[^a-z0-9]/g, '');
async function orcidReviews() {
  const j = await get(`https://pub.orcid.org/v3.0/${ORCID}/peer-reviews`, { accept: 'application/json' });
  const rows = (j.group || []).map(g => ({ id: g['external-ids']?.['external-id']?.[0]?.['external-id-value'] || '', n: (g['peer-review-group'] || []).length }));
  const reviews = rows.reduce((s, r) => s + r.n, 0);
  if (!reviews) throw new Error('no reviews returned');
  // Update counts by journal name. Groups without a public name keep the entry already on file.
  const m = new Map((live.orcid?.journals || []).map(x => [jkey(x[0]), [...x]])), unnamed = [];
  for (const r of rows) {
    const n = await journalName(r.id);
    if (!n) { unnamed.push(`${r.id} (${r.n})`); continue; }
    if (m.has(jkey(n))) m.get(jkey(n))[1] = r.n; else m.set(jkey(n), [n, r.n]);
  }
  if (unnamed.length) console.log('      review groups without a journal name:', unnamed.join(', '));
  return { reviews, groups: rows.length, journals: [...m.values()] };
}

async function crossref() {
  const out = new Map();
  for (const n of ['Atul Kathole', 'Atul B Kathole']) {
    const j = await get(`https://api.crossref.org/works?query.author=${encodeURIComponent(n)}&rows=80&filter=from-pub-date:2024-01-01&select=DOI,title,type,published,container-title,author,editor,publisher`);
    for (const w of j.message?.items || []) {
      if (![...(w.author || []), ...(w.editor || [])].some(isMe)) continue;
      const t = clean(w.title?.[0]); if (!t || out.has(key(t))) continue;
      out.set(key(t), { t, v: clean(w['container-title']?.[0] || w.publisher), y: w.published?.['date-parts']?.[0]?.[0] || 0, type: w.type, url: 'https://doi.org/' + w.DOI });
    }
  }
  return [...out.values()];
}

async function news() {
  const out = new Map();
  const dec = s => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').trim();
  const tag = (s, t) => dec((s.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [, ''])[1]);
  let ok = 0;
  for (const n of NAMES) try {
    const xml = await get(`https://news.google.com/rss/search?q=${encodeURIComponent(`"${n}"`)}&hl=en-IN&gl=IN&ceid=IN:en`, {}, true); ok++;
    for (const it of xml.match(/<item>[\s\S]*?<\/item>/g) || []) {
      const x = { title: tag(it, 'title'), link: tag(it, 'link'), date: tag(it, 'pubDate'), source: tag(it, 'source') };
      if (/^https:\/\//.test(x.link) && !out.has(key(x.title))) out.set(key(x.title), x);
    }
  } catch {}
  if (!ok) throw new Error('Google News unavailable');
  return [...out.values()].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 20);
}

async function books() {
  const out = new Map(), k = process.env.GOOGLE_API_KEY ? '&key=' + process.env.GOOGLE_API_KEY : '';
  for (const n of ['Atul Kathole', 'Atul B Kathole', 'Atul Baliram Kathole']) {
    const j = await get(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(`inauthor:"${n}"`)}&maxResults=40&printType=books${k}`);
    for (const { volumeInfo: v = {} } of j.items || []) {
      if (!(v.authors || []).some(a => /^(dr\.?\s*)?atul\b.*kathole/i.test(a)) || out.has(key(v.title))) continue;
      out.set(key(v.title), { title: v.title, subtitle: v.subtitle || '', people: v.authors.join(', '), publisher: v.publisher || '', date: v.publishedDate || '', cover: (v.imageLinks?.thumbnail || '').replace('http://', 'https://'), link: (v.infoLink || '').replace('http://', 'https://') });
    }
  }
  return [...out.values()];
}

async function scholar() {
  const j = await get(`https://serpapi.com/search.json?engine=google_scholar_author&author_id=${SCHOLAR}&hl=en&num=100&api_key=${process.env.SERPAPI_KEY}`);
  const row = k => (j.cited_by?.table || []).find(r => r[k])?.[k] || {}, since = o => o[Object.keys(o).find(k => k.startsWith('since'))];
  const c = row('citations'), h = row('h_index'), i = row('i10_index'); if (!c.all) throw new Error('empty result');
  return { asOf: today, citations: c.all, citationsSince: since(c), hIndex: h.all, hIndexSince: since(h), i10: i.all, i10Since: since(i),
    sinceYear: +(Object.keys(c).find(k => k.startsWith('since')) || '').replace(/\D/g, '') || 2021,
    perYear: Object.fromEntries((j.cited_by.graph || []).map(g => [g.year, g.citations])),
    // only papers that list A. Kathole as an author: the Scholar profile also contains other people's papers
    paperCitations: (j.articles || []).filter(a => /\bA\w*\.?\s?B?\.?\s?Kathole/i.test(a.authors || '') && a.cited_by?.value).map(a => [a.title, a.cited_by.value]) };
}

async function scopus() {
  const cites = []; let total = 1;
  for (let s = 0; s < total && s < 400; s += 25) {
    const r = (await get(`https://api.elsevier.com/content/search/scopus?query=AU-ID(${SCOPUS})&count=25&start=${s}&field=citedby-count`, { 'X-ELS-APIKey': process.env.SCOPUS_API_KEY, accept: 'application/json' }))['search-results'];
    total = +r['opensearch:totalResults']; cites.push(...r.entry.map(e => +e['citedby-count'] || 0));
  }
  if (!total) throw new Error('empty result');
  cites.sort((a, b) => b - a);
  return { asOf: today, documents: total, citations: cites.reduce((a, b) => a + b, 0), hIndex: cites.filter((c, i) => c >= i + 1).length };
}

const run = async (name, fn) => { try { const r = await fn(); live.sources[name] = today; console.log('ok   ', name); return r; } catch (e) { console.log('kept ', name, '-', e.message); return null; } };

const works = await run('ORCID', orcidWorks), rev = await run('ORCID reviews', orcidReviews);
live.orcid = { ...live.orcid,
  asOf: works && rev ? today : live.orcid?.asOf,
  works: works ? works.length : live.orcid?.works,
  reviews: rev ? rev.reviews : live.orcid?.reviews,
  journalCount: rev ? rev.groups : live.orcid?.journalCount,
  journals: rev ? rev.journals : live.orcid?.journals };
const cr = await run('Crossref', crossref);
const m = new Map((live.works || []).map(w => [key(w.t), w]));
for (const w of [...(works || []), ...(cr || [])]) if (w.y >= 2024 && !m.has(key(w.t))) m.set(key(w.t), w);
live.works = [...m.values()].sort((a, b) => b.y - a.y);
live.news = await run('Google News', news) || live.news || [];
live.books = await run('Google Books', books) || live.books || [];
if (process.env.SERPAPI_KEY) live.scholar = await run('Google Scholar', scholar) || live.scholar;
if (process.env.SCOPUS_API_KEY) live.scopus = await run('Scopus', scopus) || live.scopus;
live.updated = new Date().toISOString();
write('live.json', live);

const newest = k => [live[k], prof[k]].filter(Boolean).sort((a, b) => b.asOf.localeCompare(a.asOf))[0] || {};
const g = newest('scholar'), s = newest('scopus'), e = prof.elsevier || {};
const row = { d: today, citations: g.citations, hIndex: g.hIndex, i10: g.i10, scopusCitations: s.citations, scopusDocs: s.documents, works: live.orcid.works, reviews: live.orcid.reviews,
  days: e.asOf ? e.daysRemaining - Math.round((Date.parse(today) - Date.parse(e.asOf)) / 864e5) : undefined };
write('history.json', [...history.filter(h => h.d !== today), row].slice(-400));
console.log(row);
