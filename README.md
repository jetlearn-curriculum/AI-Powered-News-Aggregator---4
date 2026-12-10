# AI Architects · Science News Aggregator

A clean, kid-friendly (ages 10–14) news aggregator with smart RSS/Atom feed discovery, kid-safety filtering, optional server-side Gemini reading-level summaries, source filtering, keyword search, and read-aloud support.

> **For Learners & Educators:**
> - **GitHub Pages** works out of the box with **no API key required** — stories are checked for kid-safety and published using clean feed snippets.
> - **Optional AI summaries** only run on the server when you supply your own `GEMINI_API_KEY` in **Settings > Secrets** (or a local `.env` file), and requests are automatically capped in `config.json` (`maxAiRequestsPerHour` and `maxAiRequestsPerDay`).

## Key Features

- **In-app website manager:** Click **+ Add / Manage websites**, paste a website URL or RSS/Atom feed link, and load its latest stories.
- **Smart feed discovery:** Automatically strips tracking parameters, checks section-aware feed paths (e.g. `/india`, `/science`), inspects HTML pages for RSS/Atom links, checks known RSS mirrors (such as FeedBurner for NDTV, BBC, and NatGeo Kids UK), and falls back to Google News RSS when needed.
- **Kid-safety & reading-level adaptation:** Filters out mature/graphic topics and optionally uses Gemini (`gemini-4-hydrogen`) to rewrite headlines and 2-sentence summaries in a single batched server-side call.
- **Built-in API request cap:** Limits Gemini API calls per hour and per day (defaults: `10` per hour, `25` per day) so keys are protected from overuse.
- **Manage & refresh sources:** View active websites (up to 8), remove sources with one click, and refresh stories on demand when running the Node server.

## How This Repo Works

| File | What it does |
| --- | --- |
| `index.html` | Frontend UI: topic filters, search, read-aloud toggle, large-text toggle, **About This Feed** walkthrough, and the **+ Add / Manage websites** panel. |
| `config.json` | Settings and active `sources` list (`name` and `feedUrl`), topic title, `maxArticles`, `maxAiRequestsPerHour`, `maxAiRequestsPerDay`, `model`, and summary prompt. |
| `public/news.json` | Stored articles and `updatedAt` timestamp displayed by the website. |
| `server.js` | Express server (port `3000`) serving the site and `/api/sources` + `/api/refresh` endpoints. |
| `scripts/feed-utils.mjs` | Shared URL validation, parallel RSS/Atom feed discovery, XML parsing, and entity/stub cleanup. |
| `scripts/reading-level.mjs` | Kid-safety filtering, snippet cleanup, hourly/daily API request cap, and optional Gemini ages 10–14 rewriting. |
| `scripts/update-news.mjs` | Fetches configured feeds, deduplicates stories, adapts reading level in one batch, and writes `public/news.json`. |
| `scripts/add-source.mjs` | CLI / GitHub Action script to discover a feed and add it to `config.json`. |
| `.github/workflows/` | GitHub Actions workflows for publishing to GitHub Pages (`update-site.yml`) and adding websites via Issues (`add-source.yml`). |

---

## Deploying with GitHub Pages (GitHub-Only Setup)

You can host and update the entire site using GitHub Pages and GitHub Actions with no extra accounts:

### 1. Turn on GitHub Pages and Permissions
1. Push your code to the `main` branch on GitHub.
2. Open your repository **Settings → Pages** and under **Build and deployment → Source**, choose **GitHub Actions**.
3. Open **Settings → General → Features** and make sure **Issues** is checked (needed for the on-page **+ Add / Manage websites** button).
4. Open **Settings → Actions → General → Workflow permissions**, choose **Read and write permissions**, and click **Save**.

### 2. Publish Your Site
1. Open the **Actions** tab in your repository.
2. Click **Update and publish site** → **Run workflow** → **Run workflow**.
3. Wait about 1 minute for the green checkmark, then open the GitHub Pages link shown in the workflow summary (or in **Settings → Pages**).
   - Scheduled updates also run automatically every 3 hours (`cron` in `.github/workflows/update-site.yml`), and whenever you push changes to `main`.

### 3. Add or Remove News Websites on GitHub Pages
You have two ways to update your websites when using GitHub Pages only:

- **Option A — From the website UI (2-step GitHub Issue):**
  1. On your GitHub Pages site, click **+ Add / Manage websites**, paste a website URL, and click **Add it**.
  2. GitHub opens a new Issue page — click **Create** (or **Submit new issue**). *(If you see a 404 page, turn on **Issues** in **Settings → General → Features**.)*
  3. A bot (`Add a news website` workflow) validates the feed, updates `config.json`, replies on the issue, closes it, and automatically starts **Update and publish site** so your new stories go live in ~1 minute.
- **Option B — Directly in `config.json`:**
  1. Open `config.json` on GitHub and click the **Edit (pencil)** icon.
  2. Add or remove an item inside `"sources"`, then commit directly to `main`.
  3. Pushing to `main` automatically runs **Update and publish site** and publishes your updated stories within ~1 minute.

---

## Adjusting AI Request Caps

To control how many requests can be sent to your Gemini API key (when running the Node server with your own key):

1. Open `config.json` (on GitHub, click the **Edit (pencil)** icon).
2. Change these two numbers (or set them to `0` to stop all Gemini API calls while keeping kid-safety filtering active):
   ```json
   "maxAiRequestsPerHour": 10,
   "maxAiRequestsPerDay": 25,
   ```
3. Commit your changes to `main`.

You can also override those limits with environment variables (`GEMINI_MAX_REQUESTS_PER_HOUR` and `GEMINI_MAX_REQUESTS_PER_DAY` in `.env` or **Settings > Secrets**). When a cap is reached, the site automatically falls back to kid-safety filtering and clean feed snippets.

---

## Running Locally

1. Install dependencies:
   ```bash
   npm install
   ```
2. *(Optional)* Copy `.env.example` to `.env` and set your own `GEMINI_API_KEY` if you want server-side AI summaries when adding or refreshing feeds:
   ```bash
   GEMINI_API_KEY=your_api_key_here
   GEMINI_MAX_REQUESTS_PER_HOUR=10
   GEMINI_MAX_REQUESTS_PER_DAY=25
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
| Kid-friendly world news | `https://newsforkids.net/` |
| NatGeo Kids Science | `https://www.natgeokids.com/uk/category/discover/science/rss` |
| NDTV India | `https://www.ndtv.com/india` (resolves to `https://feeds.feedburner.com/ndtvnews-india-news`) |
| TechCrunch | `https://techcrunch.com/feed/` |
