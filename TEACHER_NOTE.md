# Teacher Note: Using a Gemini API Key Safely

## 1. No API key is needed for GitHub Pages
Your learners' GitHub Pages sites work automatically with **no Gemini API key** — stories are collected from configured feeds, checked for kid safety, and displayed with clean snippets.

## 2. Never put an API key in code or on GitHub
- Never paste an API key into `index.html`, `config.json`, or any file committed to GitHub.
- Never commit a `.env` file (`.env` is already listed in `.gitignore`).
- GitHub Actions builds (`.github/workflows/update-site.yml`) run without a `GEMINI_API_KEY` secret so no shared organization or company key is used.

## 3. Enabling optional AI summaries (Ages 10–14) on a personal server
When learners run their own copy locally (`npm run dev`) or in their own server workspace:
- Add their personal key externally in **Settings > Secrets** (or a local `.env` file copied from `.env.example`) as `GEMINI_API_KEY`.
- Summaries are generated in **1 batched server-side request** per update instead of one request per article.
- `config.json` caps usage automatically:
  ```json
  "maxAiRequestsPerHour": 10,
  "maxAiRequestsPerDay": 25
  ```
  Lower those numbers or set them to `0` anytime to pause Gemini API calls while keeping kid-safety filtering active.
