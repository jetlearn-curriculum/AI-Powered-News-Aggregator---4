// Shared pure feed-discovery, parsing, and config helpers.
// No top-level await, no import.meta.url, and no filesystem reads at load time
// so serverless bundlers (e.g. Netlify esbuild) can bundle cleanly in ESM or CJS.

export const FETCH_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
};

export function sameStory(link) {
  try {
    const tidy = new URL(link);
    tidy.search = '';
    tidy.hash = '';
    return tidy.toString().replace(/\/$/, '');
  } catch {
    return link;
  }
}

export function sourcesFromConfig(cfg = {}) {
  if (Array.isArray(cfg.sources) && cfg.sources.length) {
    return cfg.sources
      .filter((s) => s && s.feedUrl)
      .map((s, i) => ({ name: s.name || `Source ${i + 1}`, feedUrl: s.feedUrl }));
  }
  if (cfg.feedUrl) return [{ name: cfg.topic || 'News', feedUrl: cfg.feedUrl }];
  return [];
}

function decodeEntitiesOnce(text) {
  return text
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#8217;|&rsquo;/gi, "'").replace(/&#8216;|&lsquo;/gi, "'")
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/gi, '"').replace(/&#8211;|&ndash;/gi, '-').replace(/&#8212;|&mdash;/gi, '-')
    .replace(/&nbsp;|&#160;/gi, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/gi, '&');
}

export function cleanXmlText(text = '') {
  let out = String(text || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  out = out.replace(/<[^>]+>/g, ' ');
  // Decode twice to handle double-escaped HTML inside RSS descriptions (e.g. &amp;nbsp;)
  out = decodeEntitiesOnce(decodeEntitiesOnce(out));
  return out
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

export function parseFeed(xml) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map((block) => {
    const rawDate = cleanXmlText(firstTag(block, ['pubDate', 'published', 'updated', 'dc:date']));
    const date = rawDate ? new Date(rawDate) : null;
    const title = cleanXmlText(firstTag(block, ['title']));
    const rawSource = cleanXmlText(firstTag(block, ['source']));
    let snippet = cleanXmlText(firstTag(block, ['description', 'summary', 'content:encoded', 'content']));

    // Google News RSS descriptions only repeat "<headline> <publisher>".
    // Replace redundant stubs so cards never show duplicate title+source text.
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

export async function getFeedText(feedUrl, timeoutMs = 8000) {
  const res = await fetch(feedUrl, {
    headers: FETCH_HEADERS,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`The feed answered with error ${res.status}. Check the address in config.json.`);
  return res.text();
}

export function tidyAddress(raw) {
  let text = String(raw || '').trim();
  if (!text) throw new Error('No web address was given.');
  if (text.length > 500) throw new Error('That address is too long to be real.');
  if (!/^https?:\/\//i.test(text)) text = 'https://' + text;

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`"${raw}" is not a web address.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only ordinary web addresses work here.');
  }
  const host = url.hostname.toLowerCase();
  const blocked = host === 'localhost'
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || /^\d+\.\d+\.\d+\.\d+$/.test(host)
    || host.startsWith('[');
  if (blocked) throw new Error('That address is not a public website.');
  return url.toString();
}

async function fetchTextFast(address, timeoutMs = 3500) {
  const res = await fetch(address, {
    headers: FETCH_HEADERS,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`answered with error ${res.status}`);
  return res.text();
}

function looksLikeAFeed(text) {
  return /<rss[\s>]/i.test(text) || /<feed[\s>]/i.test(text) || /<channel[\s>]/i.test(text);
}

function countStories(text) {
  const items = text.match(/<item[\s>]/gi) || text.match(/<entry[\s>]/gi) || [];
  return items.length;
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
    .replace(/\s+/g, ' ')
    .trim();

  name = name.split(/\s+(?:[|–—]|-{1,2}|·)\s+/)[0].trim();
  const unquoted = name.replace(/^["'“”]+|["'“”]+$/g, '').trim();

  const looksGenericOrJunk = !unquoted
    || /records found|search|google news|^site:|^(rss|feed|home|news|atom|untitled)$/i.test(unquoted);
  if (looksGenericOrJunk) {
    return fallbackNameFromUrl(originalAddress);
  }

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
  const tags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of tags) {
    if (!/rel=["']?alternate/i.test(tag)) continue;
    if (!/type=["']?application\/(rss|atom|xml)\+?xml/i.test(tag)) continue;
    const href = tag.match(/href=["']([^"']+)["']/i);
    if (href) {
      try { found.push(new URL(href[1].replace(/&amp;/g, '&'), address).toString()); } catch { /* skip */ }
    }
  }

  const anchors = html.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi) || [];
  for (const a of anchors) {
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
    if (cleanPath && cleanPath !== '/') {
      scopes.push(`site:${host}${cleanPath}`);
    }
    scopes.push(`site:${host}`);
    return scopes.map(
      (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`
    );
  } catch {
    return [];
  }
}

export async function findFeed(rawAddress) {
  const address = tidyAddress(rawAddress);
  const url = new URL(address);
  const root = `${url.protocol}//${url.host}`;
  const cleanPath = url.pathname.replace(/\/+$/, '');
  const cleanBase = `${root}${cleanPath}`;

  const tried = [];
  const checked = new Set();

  const probeCandidate = async (candidate, inspectHtml = false, timeoutMs = 3000) => {
    if (checked.has(candidate)) return null;
    checked.add(candidate);
    try {
      const text = await fetchTextFast(candidate, timeoutMs);
      if (looksLikeAFeed(text)) {
        const stories = countStories(text);
        if (stories > 0) {
          return {
            feedUrl: candidate,
            name: nameFromFeed(text, candidate, address),
            stories,
          };
        }
        tried.push(`${candidate} (the feed is empty)`);
        return null;
      }

      if (inspectHtml) {
        const links = feedLinksInPage(text, candidate);
        if (links.length > 0) {
          const nested = await Promise.allSettled(
            links.map(async (pointed) => {
              if (checked.has(pointed)) return null;
              checked.add(pointed);
              const feedText = await fetchTextFast(pointed, 3000);
              if (looksLikeAFeed(feedText)) {
                const stories = countStories(feedText);
                if (stories > 0) {
                  return {
                    feedUrl: pointed,
                    name: nameFromFeed(feedText, pointed, address),
                    stories,
                  };
                }
              }
              return null;
            })
          );
          for (const outcome of nested) {
            if (outcome.status === 'fulfilled' && outcome.value) return outcome.value;
          }
        }
      }
      tried.push(candidate);
    } catch (err) {
      tried.push(`${candidate} (${err.message})`);
    }
    return null;
  };

  const probeBatch = async (urls, inspectHtml = false, timeoutMs = 2800) => {
    const unique = [...new Set(urls)].filter((u) => !checked.has(u));
    if (unique.length === 0) return null;
    const results = await Promise.allSettled(
      unique.map((u) => probeCandidate(u, inspectHtml, timeoutMs))
    );
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) return r.value;
    }
    return null;
  };

  // Tier 1: Direct URL + known mirrors + primary path/root RSS endpoints (parallel, ~3s max)
  const tier1 = [
    address,
    ...knownPublisherFeeds(address),
    ...(cleanBase !== address ? [cleanBase] : []),
    ...(cleanPath && cleanPath !== '/'
      ? [`${cleanBase}/feed`, `${cleanBase}/rss`, `${cleanBase}/rss.xml`, `${cleanBase}/feed.xml`]
      : []),
    `${root}/feed`,
    `${root}/rss`,
    `${root}/feed.xml`,
    `${root}/rss.xml`,
  ];

  const foundTier1 = await probeBatch(tier1, true, 4500);
  if (foundTier1) return foundTier1;

  // Tier 2: Secondary feed paths + Google News RSS fallback (parallel, ~3s max)
  const tier2 = [
    ...(cleanPath && cleanPath !== '/'
      ? [`${cleanBase}.rss`, `${cleanBase}.xml`, `${root}/rss${cleanPath}`, `${root}/feed${cleanPath}`]
      : []),
    `${root}/index.xml`,
    `${root}/atom.xml`,
    ...googleNewsCandidates(address),
  ];

  const foundTier2 = await probeBatch(tier2, false, 3000);
  if (foundTier2) return foundTier2;

  throw new Error(
    `No news feed was found at that address.\n\nTried:\n- ${tried.join('\n- ')}\n\n` +
    'Not every website publishes a feed. Try another news site or paste its RSS link directly.'
  );
}

export function addToConfig(config, found) {
  let sources = Array.isArray(config.sources) ? [...config.sources] : [];
  if (!sources.length && config.feedUrl) {
    sources = [{ name: config.topic || 'News', feedUrl: config.feedUrl }];
  }

  const already = sources.find((s) => s.feedUrl === found.feedUrl);
  if (already) throw new Error(`That website is already on the list, as "${already.name}".`);
  if (sources.length >= 8) throw new Error('There are already 8 websites. Remove one before adding another.');

  let name = found.name;
  if (sources.some((s) => s.name === name)) {
    let n = 2;
    while (sources.some((s) => s.name === `${name} ${n}`)) n++;
    name = `${name} ${n}`;
  }

  sources.push({ name, feedUrl: found.feedUrl });
  const next = { ...config, sources };
  delete next.feedUrl;
  return { config: next, name };
}
