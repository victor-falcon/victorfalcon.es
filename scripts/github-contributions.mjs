// Builds public/data/github.json: one count per day for the last 53 weeks, from the commits and pull
// requests GitHub search finds for the user. The profile's own contribution calendar is private, so
// it can't be read from the API; search sees every repo the token can see.
//
// Usage: GITHUB_TOKEN=... node scripts/github-contributions.mjs [login]

import { mkdir, writeFile } from 'node:fs/promises';

const LOGIN = process.argv[2] || process.env.GITHUB_LOGIN || 'victor-falcon';
const TOKEN = process.env.GITHUB_TOKEN;
const OUTPUT = new URL('../public/data/github.json', import.meta.url);
const DAY = 86400000;
const PER_PAGE = 100;
const SEARCH_CAP = 1000; // GitHub search never returns more than 1000 results per query.

if (!TOKEN) {
  console.error('GITHUB_TOKEN is required');
  process.exit(1);
}

const isoDay = (date) => date.toISOString().slice(0, 10);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function search(kind, query, page) {
  const url = new URL(`https://api.github.com/search/${kind}`);
  url.searchParams.set('q', query);
  url.searchParams.set('per_page', String(PER_PAGE));
  url.searchParams.set('page', String(page));

  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'victorfalcon.es-contributions',
      },
    });

    if (response.ok) {
      // Search allows 30 requests a minute: wait for the window to reset instead of failing.
      if (response.headers.get('x-ratelimit-remaining') === '0') {
        const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
        await sleep(Math.max(0, reset - Date.now()) + 1000);
      }
      return response.json();
    }

    if (response.status === 403 || response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
      const wait = retryAfter ? retryAfter * 1000 : Math.max(0, reset - Date.now()) + 1000;
      console.warn(`rate limited, waiting ${Math.ceil(wait / 1000)}s`);
      await sleep(wait || 60000);
      continue;
    }

    throw new Error(`GitHub search failed (${response.status}): ${await response.text()}`);
  }

  throw new Error('GitHub search kept rate limiting');
}

// Collects every result between two days (inclusive), halving the range whenever it holds more
// results than one search can return.
async function collect(kind, qualifier, from, to, onItem) {
  const query = `${qualifier}:${isoDay(from)}..${isoDay(to)}`;
  const first = await search(kind, query, 1);

  if (first.total_count > SEARCH_CAP && to - from >= DAY) {
    const middle = new Date(from.getTime() + Math.floor((to - from) / DAY / 2) * DAY);
    await collect(kind, qualifier, from, middle, onItem);
    await collect(kind, qualifier, new Date(middle.getTime() + DAY), to, onItem);
    return;
  }

  first.items.forEach(onItem);
  const pages = Math.ceil(Math.min(first.total_count, SEARCH_CAP) / PER_PAGE);
  for (let page = 2; page <= pages; page++) {
    (await search(kind, query, page)).items.forEach(onItem);
  }
}

function monthlyRanges(start, end) {
  const ranges = [];
  let from = start;
  while (from <= end) {
    const nextMonth = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    const to = new Date(Math.min(nextMonth.getTime() - DAY, end.getTime()));
    ranges.push([from, to]);
    from = nextMonth;
  }
  return ranges;
}

// Same idea as GitHub's calendar: level 0 is no activity, 1-4 are the quartiles of the active days.
function levelsFor(counts) {
  const active = counts.filter((count) => count > 0).sort((a, b) => a - b);
  if (active.length === 0) return counts.map(() => 0);
  const quartile = (q) => active[Math.min(active.length - 1, Math.floor(active.length * q))];
  const [q1, q2, q3] = [quartile(0.25), quartile(0.5), quartile(0.75)];
  return counts.map((count) => (count === 0 ? 0 : count <= q1 ? 1 : count <= q2 ? 2 : count <= q3 ? 3 : 4));
}

function longestStreak(counts) {
  let best = 0;
  let current = 0;
  for (const count of counts) {
    current = count > 0 ? current + 1 : 0;
    best = Math.max(best, current);
  }
  return best;
}

async function main() {
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  // 53 columns like GitHub's calendar: the first one starts on the Sunday a year back.
  const yearAgo = new Date(end.getTime() - 364 * DAY);
  const start = new Date(yearAgo.getTime() - yearAgo.getUTCDay() * DAY);

  const days = Math.round((end - start) / DAY) + 1;
  const counts = new Array(days).fill(0);
  const add = (date) => {
    const index = Math.floor((Date.parse(date.slice(0, 10)) - start.getTime()) / DAY);
    if (index >= 0 && index < days) counts[index]++;
  };

  // The same commit can show up more than once (several branches or repos share it).
  const seenCommits = new Set();
  const seenPulls = new Set();

  for (const [from, to] of monthlyRanges(start, end)) {
    await collect('commits', `author:${LOGIN} author-date`, from, to, (item) => {
      if (seenCommits.has(item.sha)) return;
      seenCommits.add(item.sha);
      add(item.commit.author.date);
    });
    await collect('issues', `author:${LOGIN} type:pr created`, from, to, (item) => {
      if (seenPulls.has(item.id)) return;
      seenPulls.add(item.id);
      add(item.created_at);
    });
    console.log(`${isoDay(from)}..${isoDay(to)}: ${seenCommits.size} commits, ${seenPulls.size} PRs so far`);
  }

  const data = {
    login: LOGIN,
    start: isoDay(start),
    end: isoDay(end),
    total: counts.reduce((sum, count) => sum + count, 0),
    longestStreak: longestStreak(counts),
    counts,
    levels: levelsFor(counts).join(''),
  };

  await mkdir(new URL('.', OUTPUT), { recursive: true });
  await writeFile(OUTPUT, JSON.stringify(data) + '\n');
  console.log(`wrote ${data.total} contributions (${data.start}..${data.end})`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
