// Sample data for the local preview (npm run demo). No API calls.
// DEMO_COUNT=5000 npm run demo  -> adds generated ideas to test paging and search.

const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const reactions = (o = {}) => {
  const r = { '+1': 0, '-1': 0, laugh: 0, hooray: 0, confused: 0, heart: 0, rocket: 0, eyes: 0, ...o };
  return { reactions: r, reactionTotal: Object.values(r).reduce((a, b) => a + b, 0) };
};
const issue = (n) => ({ number: n, url: `https://github.com/your-org/roadmap/issues/${n}`, state: 'open' });

export function demoStore(extra = 0) {
  const fieldNames = {
    customfield_12163: 'Product',
    customfield_12154: 'Phase',
    customfield_12160: 'Health',
    customfield_12157: 'Goal',
    customfield_12159: 'Start date',
    customfield_12153: 'Target date',
    customfield_12155: 'Impact',
    priority: 'Priority',
    labels: 'Labels',
    assignee: 'Owner',
  };

  const records = [
    {
      id: 'a1b2c3d4e5f60718', title: 'UIID v2.23', status: 'Parking lot', statusCategory: 'new',
      created: day(3), updated: day(0),
      blocks: [],
      excerpt: '',
      fields: [
        { id: 'customfield_12163', kind: 'tags', value: ['UIID'] },
        { id: 'customfield_12154', kind: 'tags', value: ['Testing'] },
        { id: 'customfield_12160', kind: 'tags', value: ['On track'] },
        { id: 'customfield_12157', kind: 'text', value: 'The release of UIID v2.23' },
        { id: 'customfield_12159', kind: 'date', value: { start: '2026-12-03', end: '2026-12-03' } },
        { id: 'customfield_12153', kind: 'date', value: { start: '2026-12-07', end: '2026-12-07' } },
        { id: 'customfield_12155', kind: 'number', value: 5 },
        { id: 'priority', kind: 'tags', value: ['Medium'] },
        { id: 'labels', kind: 'tags', value: ['UIID', 'Version', 'Web4'] },
        { id: 'assignee', kind: 'person', value: 'Alex Example' },
      ],
      gh: issue(1), ...reactions({ '+1': 4, rocket: 2 }), commentCount: 1,
      comments: [{ author: 'octocat', url: 'https://github.com/your-org/roadmap/issues/1#c1', createdAt: day(1), body: 'Looking forward to it!' }],
    },
    {
      id: 'b2c3d4e5f6071829', title: 'Passwordless sign-in with device certificates', status: 'Delivery', statusCategory: 'indeterminate',
      created: day(40), updated: day(1),
      blocks: [
        { t: 'p', text: 'Sign in automatically with a certificate stored on your device instead of typing a password.' },
        { t: 'h', text: 'What changes' },
        { t: 'ul', items: ['Certificate selection directly in the browser', 'No password to remember', 'Works on desktop first'] },
      ],
      excerpt: 'Sign in automatically with a certificate stored on your device instead of typing a password.',
      fields: [
        { id: 'customfield_12163', kind: 'tags', value: ['UIID'] },
        { id: 'customfield_12160', kind: 'tags', value: ['On track'] },
        { id: 'customfield_12153', kind: 'date', value: { start: '2027-01-12', end: '2027-02-20' } },
        { id: 'priority', kind: 'tags', value: ['High'] },
      ],
      gh: issue(2), ...reactions({ '+1': 12, heart: 4, rocket: 7 }), commentCount: 0, comments: [],
    },
    {
      id: 'c3d4e5f607182930', title: 'Group spaces for communities', status: 'Discovery', statusCategory: 'new',
      created: day(20), updated: day(6),
      blocks: [{ t: 'p', text: 'Exploring how communities could organise themselves in their own spaces with clear moderation tools.' }],
      excerpt: 'Exploring how communities could organise themselves in their own spaces with clear moderation tools.',
      fields: [{ id: 'customfield_12163', kind: 'tags', value: ['ATRIUM'] }],
      gh: issue(3), ...reactions({ '+1': 3 }), commentCount: 0, comments: [],
    },
    {
      id: 'd4e5f60718293041', title: 'Data export in one click', status: 'Done', statusCategory: 'done',
      created: day(90), updated: day(12),
      blocks: [{ t: 'p', text: 'Download everything you have stored with us as a single archive.' }],
      excerpt: 'Download everything you have stored with us as a single archive.',
      fields: [],
      gh: issue(4), ...reactions({ hooray: 9, heart: 3 }), commentCount: 0, comments: [],
    },
  ];

  const statuses = ['Discovery', 'Ready for delivery', 'Delivery', 'Parking lot', 'Done'];
  for (let i = 0; i < extra; i++) {
    const id = (0x1000000000000000n + BigInt(i) * 7919n).toString(16).slice(-16);
    records.push({
      id, title: `Generated idea ${i + 1}`, status: statuses[i % statuses.length], statusCategory: 'new',
      created: day(i % 300), updated: day(i % 200), blocks: [{ t: 'p', text: `Sample description ${i + 1}.` }],
      excerpt: `Sample description ${i + 1}.`, fields: [], gh: issue(100 + i), ...reactions({ '+1': i % 7 }), commentCount: 0, comments: [],
    });
  }
  return { records, fieldNames };
}
