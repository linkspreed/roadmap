// GitHub REST + GraphQL client for the workflow's token.
// Writes are paced (>= 1.1 s apart) to stay below GitHub's secondary rate limits.
import { request, pacer, RateLimitError } from './http.mjs';

export function githubClient({ token, repo, apiUrl, graphqlUrl }) {
  const [owner, name] = repo.split('/');
  const api = (apiUrl || 'https://api.github.com').replace(/\/+$/, '');
  const gqlUrl = graphqlUrl || `${api}/graphql`;
  const base = `/repos/${owner}/${name}`;
  const writePace = pacer(Number(process.env.GITHUB_WRITE_PACE_MS ?? 1100));
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'public-roadmap-sync',
  };

  async function call(method, path, body, { idempotent = true } = {}) {
    if (method !== 'GET') await writePace();
    return request(
      api + path,
      {
        method,
        headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      },
      { label: `GitHub ${method} ${path.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:n')}`, idempotent }
    );
  }

  async function graphql(query, variables) {
    const data = await request(
      gqlUrl,
      { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) },
      { label: 'GitHub GraphQL' }
    );
    if (data?.errors?.length) {
      if (data.errors.some((e) => e.type === 'RATE_LIMITED')) throw new RateLimitError('GitHub GraphQL rate limited', 3_600_000);
      throw new Error(`GitHub GraphQL: ${data.errors.map((e) => e.message).join('; ').slice(0, 300)}`);
    }
    return data.data;
  }

  const REACTIONS_QUERY = `
    query($owner: String!, $name: String!, $label: String!, $after: String) {
      repository(owner: $owner, name: $name) {
        issues(first: 100, after: $after, labels: [$label], orderBy: { field: CREATED_AT, direction: ASC }) {
          pageInfo { hasNextPage endCursor }
          nodes {
            number
            state
            comments { totalCount }
            reactionGroups { content reactors { totalCount } }
          }
        }
      }
    }`;

  return {
    async ensureLabel(label) {
      try {
        await call('GET', `${base}/labels/${encodeURIComponent(label)}`);
      } catch (e) {
        if (e.status !== 404) throw e;
        await call('POST', `${base}/labels`, { name: label, color: '7C3AED', description: 'Mirrored from the public roadmap' });
      }
    },

    createIssue: (data) => call('POST', `${base}/issues`, data, { idempotent: false }),
    updateIssue: (number, patch) => call('PATCH', `${base}/issues/${number}`, patch),

    /** All issues with the label, oldest first, page by page (resumable). */
    async *labelIssuePages(label, startPage = 1) {
      for (let page = startPage; ; page++) {
        const items = await call('GET', `${base}/issues?labels=${encodeURIComponent(label)}&state=all&sort=created&direction=asc&per_page=100&page=${page}`);
        yield { page, items };
        if (items.length < 100) return;
      }
    },

    /** All issue comments in the repo updated since `since`, oldest first. */
    async *commentsSince(since) {
      const s = since ? `&since=${encodeURIComponent(since)}` : '';
      for (let page = 1; ; page++) {
        const items = await call('GET', `${base}/issues/comments?sort=updated&direction=asc&per_page=100&page=${page}${s}`);
        yield items;
        if (items.length < 100) return;
      }
    },

    async listIssueComments(number) {
      const all = [];
      for (let page = 1; ; page++) {
        const items = await call('GET', `${base}/issues/${number}/comments?per_page=100&page=${page}`);
        all.push(...items);
        if (items.length < 100) return all;
      }
    },

    /** 100 labelled issues with reaction counts per GraphQL call. */
    async reactionPage(label, after) {
      const data = await graphql(REACTIONS_QUERY, { owner, name, label, after: after || null });
      return data.repository.issues;
    },
  };
}
