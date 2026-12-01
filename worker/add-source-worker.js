// Cloudflare Worker helper for GitHub Pages — adds/removes/refreshes news
// websites and returns kid-safe stories INSTANTLY to the page while saving
// config.json back to GitHub.
//
// Optional Cloudflare Worker Secrets / Variables:
//   GITHUB_TOKEN   (Required Secret) Fine-grained GitHub PAT with Contents: Read & Write on your repo
//   GEMINI_API_KEY (Optional Secret) Enables Gemini age 10-14 reading-level rewriting
//   ALLOWED_OWNER  (Optional Var)    Restricts requests to one GitHub username/org
//   ALLOWED_REPO   (Optional Var)    Restricts requests to one repo name (or prefix)

const MAX_SOURCES = 8;

const FETCH_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
};

const UNSAFE_PATTERNS = [
  /\b(murder|murdered|homicide|manslaughter|serial killer|behead|beheading)\b/i,
  /\b(rape|raped|sexual assault|molest|molestation|porn|pornography|explicit|nsfw)\b/i,
  /\b(suicide|self-harm|overdose)\b/i,
  /\b(mass shooting|terrorist attack|suicide bomber|genocide|torture)\b/i,
  /\b(cocaine|heroin|methamphetamine|fentanyl|drug cartel)\b/i,
  /\b(online casino|sports betting|gambling)\b/i,
];

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    try {
      if (request.method === 'GET') {
        const url = new URL(request.url);
        const owner = url.searchParams.get('owner') || '';
        const repo = url.searchParams.get('repo') || '';
        assertAllowedProject(env, owner, repo);
        const { config } = await readRepoConfig(env.GITHUB_TOKEN, owner, repo);
        return json({
          sources: sourcesFromConfig(config),
          maxSources: MAX_SOURCES,
        }, 200, cors);
      }

      if (request.method !== 'POST') {
        return json({ error: 'Send a GET or POST request.' }, 405, cors);
      }

      const body = await request.json();
      const { owner, repo, action = 'add', address, feedUrl, currentArticles } = body || {};
      assertAllowedProject(env, owner, repo);

      if (action === 'remove') {
        const result = await handleRemove(env, owner, repo, feedUrl, currentArticles);
        return json(result, 200, cors);
      }

      if (action === 'refresh') {
        const result = await handleRefresh(env, owner, repo, currentArticles);
        return json(result, 200, cors);
      }

      const found = await findFeed(address);
      const result = await handleAdd(env, owner, repo, found, currentArticles);
      return json(result, 200, cors);
    } catch (err) {
      return json({ error: err.message || 'Something went wrong.' }, 400, cors);
    }
  },
};

const json = (body, status, headers) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

function assertAllowedProject(env, owner, repo) {
  if (!owner || !repo) throw new Error('Missing owner or repo.');
  if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
    throw new Error('Invalid owner or repo name.');
  }
  if (env.ALLOWED_OWNER && owner !== env.ALLOWED_OWNER) {
    throw new Error('That project is not one this helper looks after.');
  }
  if (env.ALLOWED_REPO && repo !== env.ALLOWED_REPO && !String(repo).startsWith(env.ALLOWED_REPO)) {
    throw new Error('That project is not one this helper looks after.');
  }
}

// ---------- Feed Discovery & Parsing ----------

function tidyAddress(raw) {
  let text = String(raw || '').trim();
  if (!text) throw new Error('No web address was given.');
  if (text.length > 500) throw new Error('That address is too long to be real.');
  if (!/^https?:\/\//i.test(text)) text = 'https://' + text;

  let url;
  try { url = new URL(text); } catch { throw new Error(`"${raw}" is not a web address.`); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only ordinary web addresses work here.');
  }
  const host = url.hostname.toLowerCase();
  const blocked = host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')
    || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[');
  if (blocked) throw new Error('That address is not a public website.');
  return url.toString();
}

async function fetchTextFast(address, timeoutMs = 4500) {
  const res = await fetch(address, {
    headers: FETCH_HEADERS,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`answered with error ${res.status}`);
  return res.text();
}

const looksLikeAFeed = (t) => /<rss[\s>]/i.test(t) || /<feed[\s>]/i.test(t) || /<channel[\s>]/i.test(t);
const countStories = (t) => (t.match(/<item[\s>]/gi) || t.match(/<entry[\s>]/gi) || []).length;

function decodeEntitiesOnce(text) {
  return text
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#8217;|&rsquo;/gi, "'").replace(/&#8216;|&lsquo;/gi, "'")
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/gi, '"').replace(/&#8211;|&ndash;/gi, '-').replace(/&#8212;|&mdash;/gi, '-')
    .replace(/&nbsp;|&#160;/gi, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/gi, '&');
}

function cleanXmlText(text = '') {
  let out = String(text || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  out = out.replace(/<[^>]+>/g, ' ');
  out = decodeEntitiesOnce(decodeEntitiesOnce(out));
  return out.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function firstTag(block, names) {
  for (const name of names) {
    const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
    if (m && cleanXmlText(m[1])) return m[1];
  }
  return '';
}

function linkOf(block) {
  const rss = cleanXmlText(firstTag(block, ['link']));
  if (rss) return rss;
  const atom = block.match(/<link\b[^>]*rel=["']?alternate["'][^>]*href=["']([^"']+)["']/i)
    || block.match(/<link\b[^>]*href=["']([^"']+)["']/i);
  return atom ? atom[1].replace(/&amp;/g, '&') : '';
}

function parseFeed(xml) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map((block) => {
    const rawDate = cleanXmlText(firstTag(block, ['pubDate', 'published', 'updated', 'dc:date']));
    const date = rawDate ? new Date(rawDate) : null;
    const title = cleanXmlText(firstTag(block, ['title']));
    const rawSource = cleanXmlText(firstTag(block, ['source']));
    let snippet = cleanXmlText(firstTag(block, ['description', 'summary', 'content:encoded', 'content']));

    const headlineCore = title.replace(/\s+-\s+[^-]+$/, '').trim();
    if (
      snippet
      && headlineCore
      && snippet.toLowerCase().startsWith(headlineCore.toLowerCase())
      && snippet.length <= headlineCore.length + (rawSource.length || 35) + 10
    ) {
      snippet = rawSource ? `Read this story from ${rawSource}.` : '';
    }

    return {
      title,
      link: linkOf(block),
      published: date && !isNaN(date) ? date.toISOString() : null,
      snippet: snippet.length > 400 ? snippet.slice(0, 397).replace(/\s+\S*$/, '') + '...' : snippet,
      summary: null,
    };
  }).filter((a) => a.title && a.link);
}

function fallbackNameFromUrl(originalAddress) {
  try {
    const u = new URL(originalAddress);
    const host = u.hostname.replace(/^www\./, '');
    const parts = host.split('.');
    let brand;
    if (host.includes('nationalgeographic')) {
      brand = host.startsWith('kids.') ? 'NatGeo Kids' : 'NatGeo';
    } else if (parts.length >= 3 && parts[0].length <= 6) {
      brand = `${parts[0][0].toUpperCase() + parts[0].slice(1)} ${parts[1][0].toUpperCase() + parts[1].slice(1)}`;
    } else {
      const base = parts[0];
      brand = base.length <= 4 ? base.toUpperCase() : base[0].toUpperCase() + base.slice(1);
    }
    const seg = u.pathname.split('/').filter(Boolean)[0];
    if (seg && !/^(news|index|home|rss|feed|uk|us|en)$/i.test(seg) && seg.length <= 14) {
      const cleanSeg = seg.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      return `${brand} ${cleanSeg}`.slice(0, 28);
    }
    return brand.slice(0, 28) || host;
  } catch {
    return 'News';
  }
}

function nameFromFeed(text, feedAddress, originalAddress = feedAddress) {
  const m = text.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i);
  let name = m ? m[1] : '';
  name = name
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim();
  name = name.split(/\s+(?:[|–—]|-{1,2}|·)\s+/)[0].trim();
  const unquoted = name.replace(/^["'“”]+|["'“”]+$/g, '').trim();
  const looksGenericOrJunk = !unquoted
    || /records found|search|google news|^site:|^(rss|feed|home|news|atom|untitled)$/i.test(unquoted);
  if (looksGenericOrJunk) return fallbackNameFromUrl(originalAddress);
  if (unquoted.length > 28) return unquoted.slice(0, 27).replace(/\s+\S*$/, '') + '.';
  return unquoted || fallbackNameFromUrl(originalAddress);
}

function knownPublisherFeeds(address) {
  try {
    const u = new URL(address);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const p = u.pathname.toLowerCase();
    if (host === 'ndtv.com' || host.endsWith('.ndtv.com')) {
      const list = [];
      if (p.includes('india')) list.push('https://feeds.feedburner.com/ndtvnews-india-news');
      if (p.includes('world')) list.push('https://feeds.feedburner.com/ndtvnews-world-news');
      if (p.includes('latest')) list.push('https://feeds.feedburner.com/ndtvnews-latest');
      if (p.includes('profit') || p.includes('business')) list.push('https://feeds.feedburner.com/ndtvprofit-latest');
      if (p.includes('sports')) list.push('https://feeds.feedburner.com/ndtvsports-latest');
      if (p.includes('movies') || p.includes('entertainment')) list.push('https://feeds.feedburner.com/ndtvmovies-latest');
      if (p.includes('tech') || host.includes('gadgets360')) list.push('https://feeds.feedburner.com/gadgets360-latest');
      list.push('https://feeds.feedburner.com/ndtvnews-top-stories');
      return list;
    }
    if (host === 'bbc.com' || host === 'bbc.co.uk') {
      const list = [];
      if (p.includes('science')) list.push('https://feeds.bbci.co.uk/news/science_and_environment/rss.xml');
      if (p.includes('tech')) list.push('https://feeds.bbci.co.uk/news/technology/rss.xml');
      if (p.includes('world')) list.push('https://feeds.bbci.co.uk/news/world/rss.xml');
      if (p.includes('india')) list.push('https://feeds.bbci.co.uk/news/world/asia/india/rss.xml');
      list.push('https://feeds.bbci.co.uk/news/rss.xml');
      return list;
    }
    if (host === 'kids.nationalgeographic.com' || host === 'natgeokids.com') {
      if (p.includes('science')) return ['https://www.natgeokids.com/uk/category/discover/science/rss'];
      if (p.includes('animal')) return ['https://www.natgeokids.com/uk/category/discover/animals/rss'];
      if (p.includes('history')) return ['https://www.natgeokids.com/uk/category/discover/history/rss'];
      if (p.includes('geography')) return ['https://www.natgeokids.com/uk/category/discover/geography/rss'];
      return ['https://www.natgeokids.com/uk/feed/'];
    }
  } catch { /* ignore */ }
  return [];
}

function feedLinksInPage(html, address) {
  const found = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    if (!/rel=["']?alternate/i.test(tag)) continue;
    if (!/type=["']?application\/(rss|atom|xml)\+?xml/i.test(tag)) continue;
    const href = tag.match(/href=["']([^"']+)["']/i);
    if (href) {
      try { found.push(new URL(href[1].replace(/&amp;/g, '&'), address).toString()); } catch { /* skip */ }
    }
  }
  for (const a of html.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi) || []) {
    const href = a.match(/href=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    if (/(feeds\.feedburner\.com|\/rss\b|\/feed\b|\.rss\b|\.xml\b)/i.test(href)) {
      try {
        const resolved = new URL(href.replace(/&amp;/g, '&'), address).toString();
        if (/^https?:\/\//i.test(resolved)) found.push(resolved);
      } catch { /* skip */ }
    }
  }
  return [...new Set(found)].slice(0, 6);
}

function googleNewsCandidates(address) {
  try {
    const u = new URL(address);
    const host = u.hostname.replace(/^www\./, '');
    const cleanPath = u.pathname.replace(/\/+$/, '');
    const scopes = [];
    if (cleanPath && cleanPath !== '/') scopes.push(`site:${host}${cleanPath}`);
    scopes.push(`site:${host}`);
    return scopes.map((q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`);
  } catch {
    return [];
  }
}

async function findFeed(rawAddress) {
  const address = tidyAddress(rawAddress);
  const url = new URL(address);
  const root = `${url.protocol}//${url.host}`;
  const cleanPath = url.pathname.replace(/\/+$/, '');
  const cleanBase = `${root}${cleanPath}`;
  const checked = new Set();

  const probeCandidate = async (candidate, inspectHtml = false, timeoutMs = 4500) => {
    if (checked.has(candidate)) return null;
    checked.add(candidate);
    try {
      const text = await fetchTextFast(candidate, timeoutMs);
      if (looksLikeAFeed(text)) {
        const stories = countStories(text);
        if (stories > 0) {
          return { feedUrl: candidate, name: nameFromFeed(text, candidate, address), stories, xml: text };
        }
        return null;
      }
      if (inspectHtml) {
        const links = feedLinksInPage(text, candidate);
        const nested = await Promise.allSettled(
          links.map(async (pointed) => {
            if (checked.has(pointed)) return null;
            checked.add(pointed);
            const feedText = await fetchTextFast(pointed, 3500);
            if (looksLikeAFeed(feedText) && countStories(feedText) > 0) {
              return { feedUrl: pointed, name: nameFromFeed(feedText, pointed, address), stories: countStories(feedText), xml: feedText };
            }
            return null;
          })
        );
        for (const r of nested) {
          if (r.status === 'fulfilled' && r.value) return r.value;
        }
      }
    } catch { /* try next */ }
    return null;
  };

  const probeBatch = async (urls, inspectHtml, timeoutMs) => {
    const unique = [...new Set(urls)].filter((u) => !checked.has(u));
    if (!unique.length) return null;
    const results = await Promise.allSettled(unique.map((u) => probeCandidate(u, inspectHtml, timeoutMs)));
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) return r.value;
    }
    return null;
  };

  const tier1 = [
    address,
    ...knownPublisherFeeds(address),
    ...(cleanBase !== address ? [cleanBase] : []),
    ...(cleanPath && cleanPath !== '/' ? [`${cleanBase}/feed`, `${cleanBase}/rss`, `${cleanBase}/rss.xml`, `${cleanBase}/feed.xml`] : []),
    `${root}/feed`, `${root}/rss`, `${root}/feed.xml`, `${root}/rss.xml`,
  ];
  const found1 = await probeBatch(tier1, true, 4500);
  if (found1) return found1;

  const tier2 = [
    ...(cleanPath && cleanPath !== '/' ? [`${cleanBase}.rss`, `${cleanBase}.xml`, `${root}/rss${cleanPath}`, `${root}/feed${cleanPath}`] : []),
    `${root}/index.xml`, `${root}/atom.xml`,
    ...googleNewsCandidates(address),
  ];
  const found2 = await probeBatch(tier2, false, 3500);
  if (found2) return found2;

  throw new Error('No news feed was found there. Not every website publishes one.');
}

// ---------- Kid-Safety & Age 10-14 Adaptation ----------

function isKidSafeBasic(article) {
  const text = `${article?.title || ''} ${article?.snippet || ''}`;
  return !UNSAFE_PATTERNS.some((re) => re.test(text));
}

function cleanSnippetForKids(rawSnippet = '') {
  let text = String(rawSnippet || '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/(?:…|\.\.\.)\s*Continue reading[\s\S]*$/i, '')
    .replace(/\bThe post\s+.*?\s+appeared first on\s+.*$/i, '')
    .replace(/\[\u2026\]|\[\.\.\.\]/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const sentences = text.match(/[^.!?]+[.!?]+/g);
  if (sentences && sentences.length > 2) text = sentences.slice(0, 2).join(' ').trim();
  if (text.length > 260) text = text.slice(0, 257).replace(/\s+\S*$/, '') + '...';
  return text;
}

function tidyPlainText(text = '') {
  return String(text).replace(/^#+\s.*$/gm, '').replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();
}

async function adaptArticlesForYoungReaders(articles, cfg, apiKey) {
  const preFiltered = articles.filter(isKidSafeBasic).map((a) => ({
    ...a,
    snippet: cleanSnippetForKids(a.snippet),
  }));
  const preFilteredOut = articles.length - preFiltered.length;

  if (!cfg.aiSummaries || !apiKey || preFiltered.length === 0) {
    return {
      articles: preFiltered,
      filteredCount: preFilteredOut,
      aiApplied: false,
      aiNotice: !apiKey && cfg.aiSummaries
        ? 'Kid-safety filter active. Add GEMINI_API_KEY secret in Cloudflare Worker for AI age 10–14 rewriting.'
        : null,
      aiError: null,
    };
  }

  const batch = preFiltered.slice(0, 8);
  const remainder = preFiltered.slice(8);
  const model = (!cfg.model || cfg.model === 'gemini-3.5-flash-lite') ? 'gemini-4-hydrogen' : cfg.model;

  try {
    const payload = batch.map((a, index) => ({ index, title: a.title, text: a.snippet || a.title }));
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: [
              'You are an editor for a news website read by 10 to 14 year olds (Grades 5-8).',
              'For every article in the input array, return one JSON object with the matching index:',
              '- kidSafe: false if graphic violence, murder, sexual content, self-harm, or adult-only crime; otherwise true.',
              '- adaptedTitle: clear, factual headline for ages 10-14 (plain text, no emojis).',
              '- summary: 2 short sentences at a 10-14 year old reading level using ONLY facts in the provided title and text (plain text only).',
            ].join('\n'),
          }],
        },
        contents: [{ role: 'user', parts: [{ text: `Adapt these ${payload.length} articles:\n${JSON.stringify(payload)}` }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                index: { type: 'INTEGER' },
                kidSafe: { type: 'BOOLEAN' },
                adaptedTitle: { type: 'STRING' },
                summary: { type: 'STRING' },
              },
              required: ['index', 'kidSafe', 'adaptedTitle', 'summary'],
            },
          },
        },
      }),
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) throw new Error(`Gemini error ${res.status}`);
    const data = await res.json();
    const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    const parsed = JSON.parse(raw || '[]');
    const byIndex = new Map((Array.isArray(parsed) ? parsed : []).map((x) => [x.index, x]));

    const adapted = [];
    let aiFilteredOut = 0;
    batch.forEach((article, idx) => {
      const r = byIndex.get(idx);
      if (!r) { adapted.push(article); return; }
      if (r.kidSafe === false) { aiFilteredOut++; return; }
      adapted.push({
        ...article,
        title: tidyPlainText(r.adaptedTitle || article.title) || article.title,
        summary: tidyPlainText(r.summary || '') || article.summary || null,
      });
    });

    return {
      articles: [...adapted, ...remainder],
      filteredCount: preFilteredOut + aiFilteredOut,
      aiApplied: true,
      aiNotice: null,
      aiError: null,
    };
  } catch {
    return {
      articles: preFiltered,
      filteredCount: preFilteredOut,
      aiApplied: false,
      aiNotice: null,
      aiError: null,
    };
  }
}

function normalizeStoryLink(link) {
  try {
    const tidy = new URL(link);
    tidy.search = '';
    tidy.hash = '';
    return tidy.toString().replace(/\/$/, '');
  } catch {
    return link;
  }
}

function mergeArticles(candidates, existingArticles, sources, maxTotal = 12) {
  const activeNames = new Set(sources.map((s) => s.name));
  const byKey = new Map();

  for (const a of existingArticles || []) {
    if (!a || !a.link || a.sample) continue;
    if (a.source && activeNames.size > 0 && !activeNames.has(a.source)) continue;
    const key = normalizeStoryLink(a.link);
    if (!byKey.has(key)) byKey.set(key, a);
  }
  for (const a of candidates || []) {
    if (!a || !a.link) continue;
    const key = normalizeStoryLink(a.link);
    const prev = byKey.get(key);
    if (prev) {
      byKey.set(key, { ...a, title: a.summary ? a.title : prev.title, summary: a.summary || prev.summary || null });
    } else {
      byKey.set(key, a);
    }
  }

  const all = Array.from(byKey.values()).sort((a, b) => (b.published || '').localeCompare(a.published || ''));
  const targetTotal = Math.max(maxTotal, sources.length * 4);
  if (sources.length <= 1) return all.slice(0, targetTotal);

  const perSourceMin = Math.max(3, Math.floor(targetTotal / sources.length));
  const chosen = [];
  const chosenKeys = new Set();

  for (const src of sources) {
    for (const item of all.filter((a) => a.source === src.name).slice(0, perSourceMin)) {
      const k = normalizeStoryLink(item.link);
      if (!chosenKeys.has(k)) { chosenKeys.add(k); chosen.push(item); }
    }
  }
  for (const item of all) {
    if (chosen.length >= targetTotal) break;
    const k = normalizeStoryLink(item.link);
    if (!chosenKeys.has(k)) { chosenKeys.add(k); chosen.push(item); }
  }
  return chosen.sort((a, b) => (b.published || '').localeCompare(a.published || ''));
}

// ---------- GitHub Repo Sync ----------

function sourcesFromConfig(cfg = {}) {
  if (Array.isArray(cfg.sources) && cfg.sources.length) {
    return cfg.sources.filter((s) => s && s.feedUrl).map((s, i) => ({ name: s.name || `Source ${i + 1}`, feedUrl: s.feedUrl }));
  }
  if (cfg.feedUrl) return [{ name: cfg.topic || 'News', feedUrl: cfg.feedUrl }];
  return [];
}

async function gh(token, path, options = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'ai-architects-add-source',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub said no (${res.status}).`);
  return res.json();
}

async function readRepoConfig(token, owner, repo) {
  if (!token) throw new Error('This helper has not been given a password yet.');
  const file = await gh(token, `/repos/${owner}/${repo}/contents/config.json`);
  const bytes = Uint8Array.from(atob(file.content.replace(/\n/g, '')), (c) => c.charCodeAt(0));
  const config = JSON.parse(new TextDecoder().decode(bytes));
  return { config, sha: file.sha };
}

async function writeRepoFile(token, owner, repo, path, message, contentObj, sha) {
  const body = JSON.stringify(contentObj, null, 2) + '\n';
  const bytes = new TextEncoder().encode(body);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const encoded = btoa(binary);

  await gh(token, `/repos/${owner}/${repo}/contents/${path}`, {
    method: 'PUT',
    body: JSON.stringify({
      message,
      content: encoded,
      ...(sha ? { sha } : {}),
      committer: { name: 'news-bot', email: '41898282+github-actions[bot]@users.noreply.github.com' },
    }),
  });
}

async function handleAdd(env, owner, repo, found, currentArticles) {
  const { config, sha } = await readRepoConfig(env.GITHUB_TOKEN, owner, repo);
  let sources = sourcesFromConfig(config);

  const already = sources.find((s) => s.feedUrl === found.feedUrl);
  if (already) throw new Error(`That website is already on the list, as "${already.name}".`);
  if (sources.length >= MAX_SOURCES) {
    throw new Error(`There are already ${MAX_SOURCES} websites. Remove one before adding another.`);
  }

  let name = found.name;
  if (sources.some((s) => s.name === name)) {
    let n = 2;
    while (sources.some((s) => s.name === `${name} ${n}`)) n++;
    name = `${name} ${n}`;
  }

  sources.push({ name, feedUrl: found.feedUrl });
  const nextConfig = { ...config, sources };
  delete nextConfig.feedUrl;

  const rawArticles = parseFeed(found.xml).map((item) => ({ ...item, source: name }));
  const adaptation = await adaptArticlesForYoungReaders(rawArticles, nextConfig, env.GEMINI_API_KEY);
  if (rawArticles.length > 0 && adaptation.articles.length === 0) {
    throw new Error('No age-appropriate (ages 10–14) stories were found on that website.');
  }

  await writeRepoFile(env.GITHUB_TOKEN, owner, repo, 'config.json', `Add news website: ${name}`, nextConfig, sha);

  const articles = mergeArticles(adaptation.articles, currentArticles || [], sources, nextConfig.maxArticles || 12);
  const updatedAt = new Date().toISOString();

  return {
    ok: true,
    name,
    feedUrl: found.feedUrl,
    stories: adaptation.articles.length || found.stories,
    filteredCount: adaptation.filteredCount,
    aiApplied: adaptation.aiApplied,
    aiNotice: adaptation.aiNotice,
    sources,
    articles,
    updatedAt,
  };
}

async function handleRemove(env, owner, repo, feedUrl, currentArticles) {
  if (!feedUrl) throw new Error('Missing website feedUrl.');
  const { config, sha } = await readRepoConfig(env.GITHUB_TOKEN, owner, repo);
  const current = sourcesFromConfig(config);
  const remaining = current.filter((s) => s.feedUrl !== feedUrl);
  if (remaining.length === current.length) throw new Error('That website is not on your list.');
  if (remaining.length === 0) throw new Error('Keep at least one news website in your list.');

  const nextConfig = { ...config, sources: remaining };
  delete nextConfig.feedUrl;
  await writeRepoFile(env.GITHUB_TOKEN, owner, repo, 'config.json', 'Remove news website', nextConfig, sha);

  const activeNames = new Set(remaining.map((s) => s.name));
  let articles = (currentArticles || []).filter((a) => !a.source || activeNames.has(a.source));
  if (articles.length < 4) {
    const settled = await Promise.allSettled(
      remaining.map(async (src) => parseFeed(await fetchTextFast(src.feedUrl, 4500)).map((item) => ({ ...item, source: src.name })))
    );
    const fetched = settled.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value);
    const adaptation = await adaptArticlesForYoungReaders(fetched, nextConfig, env.GEMINI_API_KEY);
    articles = mergeArticles(adaptation.articles, articles, remaining, nextConfig.maxArticles || 12);
  }

  return { ok: true, sources: remaining, articles, updatedAt: new Date().toISOString() };
}

async function handleRefresh(env, owner, repo, currentArticles) {
  const { config } = await readRepoConfig(env.GITHUB_TOKEN, owner, repo);
  const sources = sourcesFromConfig(config);
  if (sources.length === 0) throw new Error('No websites are configured.');

  const settled = await Promise.allSettled(
    sources.map(async (src) => parseFeed(await fetchTextFast(src.feedUrl, 5000)).map((item) => ({ ...item, source: src.name })))
  );
  const fresh = settled.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value);
  if (fresh.length === 0) throw new Error('Could not reach any of the configured news feeds right now.');

  const merged = mergeArticles(fresh, currentArticles || [], sources, config.maxArticles || 12);
  const needAdaptation = merged.filter((a) => !a.summary);
  const alreadyAdapted = merged.filter((a) => Boolean(a.summary));
  const adaptation = await adaptArticlesForYoungReaders(needAdaptation, config, env.GEMINI_API_KEY);
  const articles = [...alreadyAdapted, ...adaptation.articles].sort((a, b) => (b.published || '').localeCompare(a.published || ''));

  return {
    ok: true,
    count: articles.length,
    filteredCount: adaptation.filteredCount,
    aiApplied: adaptation.aiApplied,
    aiNotice: adaptation.aiNotice,
    sources,
    articles,
    updatedAt: new Date().toISOString(),
  };
}
