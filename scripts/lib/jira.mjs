// Jira Cloud REST v3 client.
// Error bodies are never written to the (public) Action log, because Jira error
// messages can contain project keys or JQL fragments.
import { request, pacer } from './http.mjs';

export function jiraClient({ baseUrl, email, token }) {
  const base = baseUrl.replace(/\/+$/, '');
  const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');
  const writePace = pacer(250);

  const safeLabel = (method, path) =>
    `Jira ${method} ${path.split('?')[0].replace(/\/issue\/[^/]+/, '/issue/:id')}`;

  async function call(method, path, body, { write = false, idempotent = true } = {}) {
    if (write) await writePace();
    return request(
      base + path,
      {
        method,
        headers: {
          Authorization: auth,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      { label: safeLabel(method, path), exposeBody: false, idempotent }
    );
  }

  return {
    /** Enhanced JQL search with token pagination. Yields issues one by one. */
    async *search(jql, fields, pageSize = 100) {
      let nextPageToken;
      do {
        const body = { jql, fields, maxResults: pageSize };
        if (nextPageToken) body.nextPageToken = nextPageToken;
        const data = await call('POST', '/rest/api/3/search/jql', body);
        for (const issue of data?.issues ?? []) yield issue;
        nextPageToken = data?.nextPageToken;
      } while (nextPageToken);
    },

    fields: () => call('GET', '/rest/api/3/field'),

    async listComments(issueId) {
      const all = [];
      let startAt = 0;
      for (;;) {
        const data = await call('GET', `/rest/api/3/issue/${encodeURIComponent(issueId)}/comment?startAt=${startAt}&maxResults=100`);
        const page = data?.comments ?? [];
        all.push(...page);
        startAt += page.length;
        if (!page.length || startAt >= (data?.total ?? 0)) break;
      }
      return all;
    },

    addComment: (issueId, adf) =>
      call('POST', `/rest/api/3/issue/${encodeURIComponent(issueId)}/comment`, { body: adf }, { write: true, idempotent: false }),

    setProperty: (issueId, key, value) =>
      call('PUT', `/rest/api/3/issue/${encodeURIComponent(issueId)}/properties/${encodeURIComponent(key)}`, value, { write: true }),

    setField: (issueId, fieldId, value) =>
      call('PUT', `/rest/api/3/issue/${encodeURIComponent(issueId)}?notifyUsers=false`, { fields: { [fieldId]: value } }, { write: true }),
  };
}
