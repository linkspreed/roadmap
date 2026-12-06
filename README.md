# LINKSPREED Roadmap

This repository contains the source code of **[roadmap.linkspreed.com](https://roadmap.linkspreed.com)** — the public roadmap of LINKSPREED.

It shows what we are exploring, building and shipping right now. Every idea on the roadmap has its own GitHub Issue where you can react and comment. Your feedback goes straight to the LINKSPREED product team.

## Give feedback

1. Open [roadmap.linkspreed.com](https://roadmap.linkspreed.com) and pick an idea.
2. Click **React & comment on GitHub**.
3. Add a reaction (👍 ❤️ 🚀 …) or write a comment.

Please keep comments respectful and on topic. Issues in this repository are created automatically from our roadmap. To suggest something new, comment on the idea that comes closest to it.

## How it works

```
Internal roadmap ──(every 30 min, GitHub Actions)──► roadmap.linkspreed.com (GitHub Pages)
        ▲                                     │
        │                                     └──► one GitHub Issue per idea
        │                                                     │
        └──────────── comments and reaction counts ◄──────────┘
```

- A scheduled GitHub Action reads the public ideas from our internal roadmap, mirrors each idea to a GitHub Issue and publishes the website.
- New comments are forwarded to the product team right away. Reaction counts are synced regularly.
- The sync works incrementally, with time and API budgets per run, so it stays reliable with any number of ideas.

## Security and privacy

- **No credentials in this repository.** All access data lives in encrypted GitHub Actions secrets. Forks and pull requests do not get access to them.
- **Only public fields are published.** E-mail addresses, @mentions, attachments and internal comments are never published.
- **No internal IDs.** Ideas are shown with a random-looking public ID. Internal references are encrypted.
- **Ideas that leave the roadmap** lose their content on the website and their GitHub Issue is closed.
- **No tracking, no third-party requests.** Fonts are self-hosted, and the site loads nothing from other servers.

Found a security issue? Please do not open a public issue. Write to [hello@linkspreed.com](mailto:hello@linkspreed.com).

## Repository structure

| Path | Purpose |
|---|---|
| `web/` | Website (HTML, CSS, vanilla JavaScript) |
| `scripts/sync.mjs` | Scheduled sync: roadmap ↔ GitHub Issues, builds the site |
| `scripts/forward-comment.mjs` | Forwards a new GitHub comment immediately |
| `scripts/lib/` | API clients, formatting, storage, site builder |
| `roadmap.config.json` | Texts, status names, visible fields, limits |
| `.github/workflows/roadmap.yml` | Schedule, sync and deployment |
| `docs/SETUP.md` | How to run your own copy |

The branch `roadmap-store` is written by the workflow and holds the sync state.

## Local preview

```bash
npm install
npm run demo
npx serve site
```

`npm run demo` builds the site with sample data and makes no API calls.
`DEMO_COUNT=5000 npm run demo` adds generated ideas to test paging and search.

## Design

The interface follows our "Soft Brutalism" design system: hard black outlines, large soft corner radii, one violet accent color, no shadows, and light and dark modes.

## License

© LINKSPREED LLC. All rights reserved.
The code is public so you can see how the roadmap works. It is not licensed for reuse unless LINKSPREED agrees in writing.
