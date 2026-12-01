# The Cloudflare Worker Helper (Instant Updates on GitHub Pages)

This lets the **Add / Manage websites** box add, remove, and refresh news websites **instantly** right on your GitHub Pages site without waiting for GitHub Actions to rebuild, while still saving your `config.json` changes back to GitHub.

It is optional. Without it, GitHub Pages uses the 2-step GitHub Issue flow. With it, you paste an address, press **Add it**, and the new stories appear immediately.

## Why a helper is needed at all

Your GitHub Pages site is static files sitting on a server. Files cannot edit themselves.
Saving changes to `config.json` in your repository requires a GitHub token, and secrets cannot live inside `index.html` where any visitor can read them.

So the token lives in a free **Cloudflare Worker** instead. The page sends the website address to your Worker, the Worker fetches and checks the feed (and optionally adapts stories for ages 10–14 with Gemini), updates `config.json` on GitHub, and sends the stories straight back to the page right away.

## Setup (takes ~5 minutes, completely free)

### 1. Make a fine-grained GitHub token

1. GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens**
2. Click **Generate new token**
3. **Repository access**: choose **Only select repositories** and pick your repository (e.g. `AI-Powered-News-Aggregator---4`)
4. **Repository permissions**: set **Contents** to **Read and write** (leave everything else as No access)
5. Click **Generate token** and copy it (GitHub shows it once)

### 2. Deploy the Worker on Cloudflare (Free Plan)

1. Sign up at [dash.cloudflare.com](https://dash.cloudflare.com) (free plan needs no credit card).
2. Go to **Compute (Workers & Pages)** → **Create** → **Create Worker**, give it a name, and click **Deploy**.
3. Click **Edit code**, replace everything with the contents of `worker/add-source-worker.js`, and click **Deploy** again.

### 3. Add secrets / variables to the Worker

In your Worker's **Settings → Variables and Secrets**:

1. Add a **Secret** named `GITHUB_TOKEN` and paste your fine-grained GitHub token.
2. *(Optional)* Add a **Secret** named `GEMINI_API_KEY` if you want newly added stories rewritten to an ages 10–14 reading level right away.
3. *(Optional)* Add plain **Variables** `ALLOWED_OWNER` (your GitHub username/org) and `ALLOWED_REPO` (your repo name or prefix) if you want an extra check beyond the token's repository scope.

### 4. Point your site to the Worker

Copy your Worker URL (e.g. `https://science-news-helper.your-name.workers.dev`) and add it to `config.json`:

```json
"addSourceHelper": "https://science-news-helper.your-name.workers.dev"
```

Commit and push `config.json` to `main`. Once GitHub Pages finishes publishing that commit, adding, removing, or refreshing websites updates your page **instantly**.

To turn it off again, delete `"addSourceHelper"` from `config.json`.

## What the helper does

- **Instant UI updates**: Fetches the RSS/Atom feed, runs kid-safety filtering (and optional Gemini age 10–14 rewriting), and returns the stories immediately to the browser.
- **Persistent sync**: Commits your updated `sources` list to `config.json` on GitHub so scheduled GitHub Actions runs keep those websites.
- **Add, remove, and refresh**: Supports adding up to 8 websites, removing active websites (`×`), and refreshing stories on demand.
- **Safety guardrails**: Rejects duplicates, private network URLs, invalid repos, and websites with no RSS/Atom feed.

## Troubleshooting

- **"This helper has not been given a password yet."** — Add the `GITHUB_TOKEN` secret in Cloudflare Worker Settings.
- **"GitHub said no (404)."** — Your token's Repository access does not include this repository.
- **"GitHub said no (403)."** — Your token is missing **Contents: Read and write** permission or has expired.
- **"That project is not one this helper looks after."** — Check `ALLOWED_OWNER` / `ALLOWED_REPO` variables if you set them in Cloudflare.
