# AI Architects · Science News Aggregator

A clean, kid-friendly (ages 10–14) news aggregator with smart RSS/Atom feed discovery, kid-safety filtering, optional Gemini AI reading-level summaries, source filtering, keyword search, and read-aloud support.

## Key Features

- **In-app website manager:** Click **+ Add / Manage websites**, paste a website URL or RSS/Atom feed link, and load its latest stories.
- **Smart feed discovery:** Automatically strips tracking parameters, checks section-aware feed paths (e.g. `/india`, `/science`), inspects HTML pages for RSS/Atom links, checks known RSS mirrors (such as FeedBurner for NDTV, BBC, and NatGeo Kids UK), and falls back to Google News RSS when needed.
- **Kid-safety & reading-level adaptation:** Filters out mature/graphic topics and optionally uses Gemini (`gemini-4-hydrogen`) to rewrite headlines and 2-sentence summaries for ages 10–14.
- **Manage & refresh sources:** View active websites (up to 8), remove sources with one click, and refresh stories on demand when running the Node server.

## How This Repo Works

| File | What it does |
| --- | --- |
| `index.html` | Frontend UI: topic filters, search, read-aloud toggle, large-text toggle, and the **+ Add / Manage websites** panel. |
| `config.json` | Settings and active `sources` list (`name` and `feedUrl`), topic title, `maxArticles`, `model`, and Gemini summary prompt. |
| `public/news.json` | Stored articles and `updatedAt` timestamp displayed by the website. |
| `server.js` | Express server (port `3000`) serving the site and `/api/sources` + `/api/refresh` endpoints. |
| `scripts/feed-utils.mjs` | Shared URL validation, parallel RSS/Atom feed discovery, XML parsing, and entity/stub cleanup. |
| `scripts/reading-level.mjs` | Kid-safety filtering, snippet cleanup, and optional Gemini ages 10–14 rewriting. |
| `scripts/update-news.mjs` | Fetches configured feeds, deduplicates stories, adapts reading level, and writes `public/news.json`. |
| `scripts/add-source.mjs` | CLI / GitHub Action script to discover a feed and add it to `config.json`. |
| `.github/workflows/` | GitHub Actions workflows for publishing to GitHub Pages (`update-site.yml`) and adding websites via Issues (`add-source.yml`). |

---

## Deploying with GitHub Pages (GitHub-Only Setup)

You can host and update the entire site using GitHub Pages and GitHub Actions with no extra accounts:

### 1. Turn on GitHub Pages and Permissions
1. Push your code to the `main` branch on GitHub.
2. Go to your repository **Settings → Pages**.
   - Under **Build and deployment → Source**, choose **GitHub Actions**.
3. Go to **Settings → General → Features** and make sure **Issues** is checked (needed if you use the on-page **+ Add / Manage websites** button).
4. Go to **Settings → Actions → General → Workflow permissions**, choose **Read and write permissions**, and click **Save**.
5. *(Optional)* To enable ages 10–14 AI summaries, go to **Settings → Secrets and variables → Actions → New repository secret**, add `GEMINI_API_KEY`, and paste your Gemini API key.

### 2. Publish Your Site
1. Open the **Actions** tab in your repository.
2. Click **Update and publish site** → **Run workflow** → **Run workflow**.
3. Wait about 1 minute for the green checkmark, then open the GitHub Pages link shown in the workflow summary (or in **Settings → Pages**).
   - Scheduled updates also run automatically every 3 hours (`cron` in `.github/workflows/update-site.yml`), and whenever you push changes to `main`.

### 3. Add or Remove News Websites on GitHub Pages
You have two ways to update your websites when using GitHub Pages only:

- **Option A — From the website UI (2-step GitHub Issue):**
  1. On your GitHub Pages site, click **+ Add / Manage websites**, paste a website URL, and click **Add it**.
  2. GitHub opens a new Issue page — click **Create** (or **Submit new issue**).
  3. A bot (`Add a news website` workflow) validates the feed, updates `config.json`, replies on the issue, closes it, and automatically starts **Update and publish site** so your new stories go live in ~1 minute.
- **Option B — Directly in `config.json`:**
  1. Open `config.json` on GitHub and click the **Edit (pencil)** icon.
  2. Add or remove an item inside `"sources"`, then commit directly to `main`.
  3. Pushing to `main` automatically runs **Update and publish site** and publishes your updated stories within ~1 minute.

---

## Running Locally

1. Install dependencies:
   ```bash
   npm install
   ```
2. *(Optional)* Create a `.env` file (see `.env.example`) and set `GEMINI_API_KEY` if you want server-side AI summaries when adding or refreshing feeds:
   ```bash
   GEMINI_API_KEY=your_api_key_here
   ```
3. Start the server on port `3000`:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:3000` in your browser.

---

## Example Feed URLs

| Topic | URL / Feed |
| --- | --- |
| Science (written for ages 10–14) | `https://www.snexplores.org/feed` |
| Space (NASA) | `https://www.nasa.gov/news-release/feed/` |
| NatGeo Kids Science | `https://www.natgeokids.com/uk/category/discover/science/rss` |
| NDTV India | `https://www.ndtv.com/india` (resolves to `https://feeds.feedburner.com/ndtvnews-india-news`) |
| TechCrunch | `https://techcrunch.com/feed/` |
