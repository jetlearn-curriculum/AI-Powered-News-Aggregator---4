// AI Architects news bot
// GitHub Actions runs this file on a timer. It:
//   1. reads the news feeds named in config.json
//   2. asks Gemini to summarise each new article
//   3. saves everything to public/news.json, which the website reads

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path, { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sameStory,
  sourcesFromConfig,
  getFeedText as fetchRemoteFeedText,
  parseFeed,
} from './feed-utils.mjs';
import {
  summariseSingleArticle,
  adaptArticlesForYoungReaders,
  isKidSafeBasic,
  cleanSnippetForKids,
  mergeArticles,
} from './reading-level.mjs';

export { sameStory, sourcesFromConfig, parseFeed };

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.CONFIG_PATH || path.resolve(__dirname, '..', 'config.json');
const NEWS_PATH = process.env.NEWS_PATH || path.resolve(__dirname, '..', 'public', 'news.json');
const FEED_FILE = process.env.FEED_FILE || '';
const MAX_SUMMARIES_PER_RUN = 12;

export async function getFeedText(feedUrl) {
  if (FEED_FILE) return readFile(FEED_FILE, 'utf8');
  return fetchRemoteFeedText(feedUrl, 20000);
}

export async function summarise(article, cfg) {
  return summariseSingleArticle(article, cfg);
}

function alreadySaved(article, savedLinks) {
  return savedLinks.has(sameStory(article.link));
}

async function main() {
  const config = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));

  if (!config.newsBot) {
    try {
      const current = JSON.parse(await readFile(NEWS_PATH, 'utf8'));
      if (current.topic !== config.topic) {
        current.topic = config.topic;
        await writeFile(NEWS_PATH, JSON.stringify(current, null, 2) + '\n');
        console.log(`Topic changed to "${config.topic}".`);
      }
    } catch { /* no news.json yet */ }
    console.log('The news bot is switched off ("newsBot": false in config.json). Website will publish with the news already saved.');
    return;
  }

  const sources = sourcesFromConfig(config);
  if (sources.length === 0) {
    console.error('::error::No websites to pull from. Add a "sources" list to config.json.');
    console.error('Your website was NOT changed.');
    process.exit(1);
  }

  const activeNames = new Set(sources.map((s) => s.name));
  let saved = { topic: config.topic, updatedAt: null, articles: [] };
  try { saved = JSON.parse(await readFile(NEWS_PATH, 'utf8')); } catch { /* first run */ }
  saved.articles = (saved.articles || []).filter(
    (a) => a && !a.sample && (!a.source || activeNames.has(a.source))
  );
  const savedLinks = new Set(saved.articles.map((a) => sameStory(a.link)));

  const fresh = [];
  const broken = [];
  for (const source of sources) {
    try {
      const items = parseFeed(await getFeedText(source.feedUrl));
      for (const item of items) item.source = source.name;
      fresh.push(...items);
      console.log(`${source.name}: ${items.length} articles.`);
    } catch (err) {
      broken.push(source.name);
      console.error(`::warning::Could not read ${source.name} (${source.feedUrl}): ${err.message}`);
    }
    if (FEED_FILE) break;
  }

  if (fresh.length === 0) {
    console.error('::error::None of the websites in config.json gave us any articles.');
    console.error('Your website was NOT changed, so it still shows the last good news.');
    process.exit(1);
  }
  if (broken.length) {
    console.log(`Carried on without: ${broken.join(', ')}.`);
  }

  const newOnes = [];
  for (const article of fresh) {
    if (!isKidSafeBasic(article)) continue;
    if (alreadySaved(article, savedLinks)) continue;
    savedLinks.add(sameStory(article.link));
    article.snippet = cleanSnippetForKids(article.snippet);
    newOnes.push(article);
  }
  console.log(`${fresh.length} articles across ${sources.length - broken.length} website(s). ${newOnes.length} counted as new.`);

  let articles = mergeArticles(newOnes, saved.articles, sources, config.maxArticles || 12);

  if (config.aiSummaries) {
    const todo = articles.filter((a) => !a.summary);
    const alreadyAdapted = articles.filter((a) => Boolean(a.summary));
    if (todo.length > 0) {
      const adaptation = await adaptArticlesForYoungReaders(todo, config, MAX_SUMMARIES_PER_RUN);
      if (adaptation.aiNotice) {
        console.log(`::notice::${adaptation.aiNotice}`);
      }
      if (adaptation.aiError) {
        console.error(`::warning::${adaptation.aiError}`);
      }
      if (adaptation.aiApplied) {
        console.log(`Adapted ${adaptation.articles.length} article(s) in 1 batched Gemini request.`);
      }
      articles = [...alreadyAdapted, ...adaptation.articles].sort((a, b) =>
        (b.published || '').localeCompare(a.published || '')
      );
    }
  }

  const out = { topic: config.topic, updatedAt: new Date().toISOString(), articles };
  await mkdir(dirname(NEWS_PATH), { recursive: true });
  await writeFile(NEWS_PATH, JSON.stringify(out, null, 2) + '\n');
  console.log(`Saved ${articles.length} articles to ${NEWS_PATH}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
