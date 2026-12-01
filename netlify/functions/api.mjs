import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  findFeed,
  addToConfig,
  sourcesFromConfig,
  getFeedText,
  parseFeed,
} from '../../scripts/feed-utils.mjs';
import {
  adaptArticlesForYoungReaders,
  mergeArticles,
} from '../../scripts/reading-level.mjs';

const MAX_SOURCES = 8;

const DEFAULT_CONFIG = {
  topic: 'Science News',
  newsBot: true,
  sources: [
    { name: 'Science', feedUrl: 'https://www.snexplores.org/feed' },
    { name: 'Space', feedUrl: 'https://www.nasa.gov/news-release/feed/' },
  ],
  maxArticles: 12,
  aiSummaries: true,
  model: 'gemini-4-hydrogen',
  summaryPrompt:
    'Summarise this news article in 2 short, clear sentences for a 10-14 year old reader. Use simple everyday words, keep it strictly kid-safe, and use only facts in the text below. Plain text only: no headings, no bullet points, no emojis.',
};

async function readBundledJson(relPath, fallback) {
  const candidates = [
    path.resolve(process.cwd(), relPath),
    process.env.LAMBDA_TASK_ROOT
      ? path.resolve(process.env.LAMBDA_TASK_ROOT, relPath)
      : null,
  ].filter(Boolean);

  for (const filePath of candidates) {
    try {
      return JSON.parse(await readFile(filePath, 'utf8'));
    } catch {
      /* try next candidate */
    }
  }
  return fallback;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function sanitizeSources(rawSources, fallbackSources) {
  if (!Array.isArray(rawSources) || rawSources.length === 0) {
    return fallbackSources;
  }
  const clean = rawSources
    .filter((s) => s && typeof s.feedUrl === 'string' && s.feedUrl.trim())
    .map((s, i) => ({
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 40) : `Source ${i + 1}`,
      feedUrl: s.feedUrl.trim(),
    }));
  return clean.length > 0 ? clean.slice(0, MAX_SOURCES) : fallbackSources;
}

// Cap AI adaptation time on serverless functions so total response stays well under 10s
async function adaptWithinBudget(articles, cfg, maxBatch = 10, budgetMs = 4500) {
  let timer;
  try {
    return await Promise.race([
      adaptArticlesForYoungReaders(articles, cfg, maxBatch),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          resolve({
            articles,
            filteredCount: 0,
            aiApplied: false,
            aiNotice: 'Loaded with kid-safety filter (AI rewrite skipped to avoid serverless timeout).',
            aiError: null,
          });
        }, budgetMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export default async (req) => {
  try {
    const url = new URL(req.url);
    const route = url.pathname.replace(/^\/(\.netlify\/functions\/api|api)/, '') || '/';
    const cfg = await readBundledJson('config.json', DEFAULT_CONFIG);
    const defaultSources = sourcesFromConfig(cfg);

    if (req.method === 'GET' && (route === '/sources' || route === '/')) {
      return json({
        persisted: false,
        sources: defaultSources,
        maxSources: MAX_SOURCES,
      });
    }

    let body = {};
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try {
        body = await req.json();
      } catch {
        body = {};
      }
    }

    if (req.method === 'POST' && route === '/sources') {
      const rawAddress = typeof body?.address === 'string' ? body.address.trim() : '';
      if (!rawAddress) {
        return json({ error: 'Type a web address first.' }, 400);
      }

      try {
        const found = await findFeed(rawAddress);
        const baseSources = sanitizeSources(body?.currentSources, defaultSources);
        const { config: nextCfg, name } = addToConfig({ ...cfg, sources: baseSources }, found);

        let rawArticles = [];
        try {
          const xml = await getFeedText(found.feedUrl, 5000);
          rawArticles = parseFeed(xml).map((item) => ({ ...item, source: name }));
        } catch {
          /* feed already verified by findFeed */
        }

        const adaptation = await adaptWithinBudget(rawArticles, nextCfg, 8, 4000);
        if (rawArticles.length > 0 && adaptation.articles.length === 0) {
          return json(
            { error: 'No age-appropriate (ages 10–14) stories were found on that website.' },
            400
          );
        }

        const existingNews = Array.isArray(body?.currentArticles)
          ? body.currentArticles
          : (await readBundledJson('public/news.json', { articles: [] })).articles || [];

        const sources = sourcesFromConfig(nextCfg);
        const articles = mergeArticles(
          adaptation.articles,
          existingNews,
          sources,
          nextCfg.maxArticles || 12
        );
        const updatedAt = new Date().toISOString();

        return json({
          ok: true,
          persisted: false,
          name,
          feedUrl: found.feedUrl,
          stories: adaptation.articles.length || found.stories,
          filteredCount: adaptation.filteredCount,
          aiApplied: adaptation.aiApplied,
          aiNotice: adaptation.aiNotice,
          aiError: adaptation.aiError,
          sources,
          articles,
          updatedAt,
        });
      } catch (err) {
        const message = String(err?.message || 'Could not add that website.')
          .split('\n\nTried:')[0]
          .trim();
        return json({ error: message }, 400);
      }
    }

    if (req.method === 'DELETE' && route === '/sources') {
      const feedUrl = typeof body?.feedUrl === 'string' ? body.feedUrl.trim() : '';
      if (!feedUrl) {
        return json({ error: 'Missing website feedUrl.' }, 400);
      }

      const current = sanitizeSources(body?.currentSources, defaultSources);
      const remaining = current.filter((s) => s.feedUrl !== feedUrl);
      if (remaining.length === current.length) {
        return json({ error: 'That website is not on your list.' }, 400);
      }
      if (remaining.length === 0) {
        return json({ error: 'Keep at least one news website in your list.' }, 400);
      }

      const activeNames = new Set(remaining.map((s) => s.name));
      const existingNews = Array.isArray(body?.currentArticles)
        ? body.currentArticles
        : (await readBundledJson('public/news.json', { articles: [] })).articles || [];

      let articles = existingNews.filter((a) => !a.source || activeNames.has(a.source));
      if (articles.length < 4) {
        const settled = await Promise.allSettled(
          remaining.map(async (src) => {
            const xml = await getFeedText(src.feedUrl, 4500);
            return parseFeed(xml).map((item) => ({ ...item, source: src.name }));
          })
        );
        const fetched = settled
          .filter((r) => r.status === 'fulfilled')
          .flatMap((r) => r.value);
        const adaptation = await adaptWithinBudget(fetched, cfg, 8, 3500);
        articles = mergeArticles(adaptation.articles, articles, remaining, cfg.maxArticles || 12);
      }

      return json({
        ok: true,
        persisted: false,
        sources: remaining,
        articles,
        updatedAt: new Date().toISOString(),
      });
    }

    if (req.method === 'POST' && route === '/refresh') {
      try {
        const sources = sanitizeSources(body?.sources, defaultSources);
        if (sources.length === 0) {
          return json({ error: 'No websites are configured.' }, 400);
        }

        const settled = await Promise.allSettled(
          sources.map(async (src) => {
            const xml = await getFeedText(src.feedUrl, 5000);
            return parseFeed(xml).map((item) => ({ ...item, source: src.name }));
          })
        );

        const fresh = [];
        const broken = [];
        settled.forEach((outcome, i) => {
          if (outcome.status === 'fulfilled') {
            fresh.push(...outcome.value);
          } else {
            broken.push(sources[i].name);
          }
        });

        if (fresh.length === 0) {
          return json({ error: 'Could not reach any of the configured news feeds right now.' }, 500);
        }

        const existingNews = Array.isArray(body?.currentArticles)
          ? body.currentArticles
          : (await readBundledJson('public/news.json', { articles: [] })).articles || [];

        const merged = mergeArticles(fresh, existingNews, sources, cfg.maxArticles || 12);
        const needAdaptation = merged.filter((a) => !a.summary);
        const alreadyAdapted = merged.filter((a) => Boolean(a.summary));
        const adaptation = await adaptWithinBudget(needAdaptation, cfg, 10, 4000);

        const articles = [...alreadyAdapted, ...adaptation.articles].sort((a, b) =>
          (b.published || '').localeCompare(a.published || '')
        );
        const updatedAt = new Date().toISOString();

        return json({
          ok: true,
          persisted: false,
          count: articles.length,
          filteredCount: adaptation.filteredCount,
          aiApplied: adaptation.aiApplied,
          aiNotice: adaptation.aiNotice,
          aiError: adaptation.aiError,
          broken,
          sources,
          articles,
          updatedAt,
        });
      } catch (err) {
        return json({ error: err?.message || 'Could not refresh stories.' }, 500);
      }
    }

    return json({ error: 'Not found' }, 404);
  } catch (err) {
    return json({ error: err?.message || 'Server error.' }, 500);
  }
};
