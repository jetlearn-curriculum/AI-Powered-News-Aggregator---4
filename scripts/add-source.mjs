// Adds a news website to config.json.
// Run by hand for testing:  node scripts/add-source.mjs "https://www.nasa.gov/"

import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { findFeed, addToConfig } from './feed-utils.mjs';

export { findFeed, addToConfig };

const CONFIG_PATH = process.env.CONFIG_PATH || 'config.json';

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = async (key, value) => {
    if (!process.env.GITHUB_OUTPUT) return;
    const token = `EOF_${Math.random().toString(36).slice(2)}`;
    await appendFile(process.env.GITHUB_OUTPUT, `${key}<<${token}\n${value}\n${token}\n`);
  };

  try {
    const found = await findFeed(process.argv[2] || process.env.SOURCE_URL);
    const config = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
    const { config: next, name } = addToConfig(config, found);
    await writeFile(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n');
    const line = `Added "${name}" (${found.feedUrl}), ${found.stories} stories.`;
    console.log(line);
    await report('result', 'added');
    await report('message', `Added **${name}**.\n\nFeed: ${found.feedUrl}\nStories found: ${found.stories}\n\nYour site updates on its next run, or press Run workflow on the Actions tab to see it now.`);
  } catch (err) {
    console.error(err.message);
    await report('result', 'failed');
    await report('message', err.message);
    process.exit(1);
  }
}
