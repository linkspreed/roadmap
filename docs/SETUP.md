# Setup

This guide explains how to connect the roadmap to Jira Product Discovery and publish it with GitHub Pages.
It contains no credentials. Store every value that identifies your Jira site in **GitHub Secrets**.

## 1. Prerequisites

- A public GitHub repository with this code on the `main` branch
- A Jira Product Discovery project
- A Jira account for the sync (a dedicated bot account is recommended) that can:
  - see the ideas
  - add comments (role **Contributor** or higher)
  - edit ideas, to store reaction counts (role **Creator**). Without this permission everything else still works.

## 2. Create a Jira API token

1. Sign in with the sync account at <https://id.atlassian.com/manage-profile/security/api-tokens>.
2. Click **Create API token**, name it (e.g. `roadmap-sync`), and choose the longest expiry.
3. Copy the token and add a calendar reminder to renew it before it expires.

## 3. Create the GitHub secrets

Go to **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Required | Value |
|---|---|---|
| `JIRA_BASE_URL` | yes | `https://<your-site>.atlassian.net` |
| `JIRA_EMAIL` | yes | E-mail address of the sync account |
| `JIRA_API_TOKEN` | yes | Token from step 2 |
| `JIRA_JQL` | yes | Which ideas are public, e.g. `project = ABC AND issuekey >= ABC-7` |
| `ROADMAP_SECRET` | yes | Random string with at least 32 characters (see below) |
| `JIRA_REACTIONS_FIELD_ID` | no | ID of a Jira number field for the total reaction count, e.g. `customfield_12345` |

Notes:

- Leave `ORDER BY` out of `JIRA_JQL`. The sync sets the order itself.
- **Never change `ROADMAP_SECRET` after the first run.** Public IDs, links and the encrypted references in GitHub Issues depend on it.

Create `ROADMAP_SECRET` in PowerShell:

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { '{0:x2}' -f $_ })
```

Or in a Linux or macOS terminal:

```bash
openssl rand -hex 32
```

## 4. Choose the fields for the detail page

The overview only shows status, title and a short description. The detail page of each idea shows the fields listed in `roadmap.config.json` under `fields`, in that order:

```json
"fields": [
  { "id": "customfield_12163" },
  { "id": "customfield_12155", "label": "Impact", "type": "rating", "max": 5 },
  { "id": "priority" }
]
```

| Key | Meaning |
|---|---|
| `id` | Jira field ID (`customfield_…`, `priority`, `labels`, `assignee`, …) |
| `label` | Optional. Public name. If missing, the field name from Jira is used. |
| `type` | Optional. `rating` shows dots (with `max`), `text` shows an option as plain text. If missing, the type is detected automatically. |

To find field IDs, open `https://<your-site>.atlassian.net/rest/api/3/field` in a browser while signed in to Jira.
Only add fields that may be public. People are shown by name only, never by e-mail address.

## 5. Statuses

`columns` in `roadmap.config.json` sets the order, public name, color and pulsing dot (`live`) for each Jira status.
Statuses that are not listed are added at the end automatically. Statuses in `hiddenStatuses` are never published.

## 6. Enable GitHub Pages and the custom domain

1. **Settings → Pages → Build and deployment → Source:** select **GitHub Actions**.
2. Add a DNS record at your domain provider:

   | Type | Name | Value |
   |---|---|---|
   | CNAME | `roadmap` | `<github-user-or-organization>.github.io` |

3. **Settings → Pages → Custom domain:** enter the domain (e.g. `roadmap.example.com`) and click **Save**.
4. As soon as the DNS check succeeds, enable **Enforce HTTPS**.
5. Recommended: verify the domain under your account or organization settings (**Pages → Add a domain**) to protect it from takeover.

Set `siteUrl` in `roadmap.config.json` to the same address.

## 7. Workflow permissions

**Settings → Actions → General → Workflow permissions:** the workflow requests the permissions it needs itself. If your organization restricts this, allow **Read and write permissions**.

## 8. First run

1. **Actions → Roadmap → Run workflow**.
2. The first run creates the `roadmap` label, the `roadmap-store` branch and the first GitHub Issues, then deploys the site.
3. After that, the workflow runs every 30 minutes, on every push to `main`, and on every new comment.

A run that has nothing to publish skips the deployment.

## Scaling and limits

The sync is designed for very large roadmaps (100,000+ ideas):

| Area | How it scales |
|---|---|
| Reading Jira | Every run only fetches ideas changed since the last run. Once a day, only the IDs are checked to find removed ideas. New ideas are loaded in batches of 100. |
| Rate limits | Automatic retries with backoff for HTTP 429/5xx. Retry-After and GitHub rate-limit headers are respected. If a limit is reached, the run saves its progress and continues next time. |
| GitHub Issues | At most `githubWritesPerRun` writes per run (default 150), spaced at least one second apart (GitHub's secondary limits). The first backfill of a very large roadmap therefore takes several days. Ideas without an issue yet show "The discussion opens with one of the next updates". |
| Reactions | Read via GraphQL, 100 issues per request, in rotation (`githubReactionPagesPerRun`, default 20 → 2,000 issues per run). |
| Comments | Read incrementally for the whole repository (`since`). |
| Run time | Each run stops new work after `runMinutes` (default 20) and saves its state. |
| Website | Data is split into small files: paged status lists, one file per idea, and a search index that loads only when someone searches. |
| Safety stop | If more than half of the public ideas would be removed at once (e.g. a broken JQL), the run stops. Start a manual run with **full sync** if the removal is intended. |

All limits can be changed in `roadmap.config.json` under `limits`.

## Good to know

- Reacting and commenting require a GitHub account.
- GitHub does not start workflows for reactions. Reaction counts are updated by the scheduled runs.
- Edited or deleted GitHub comments are updated on the website but not in Jira.
- GitHub can delay scheduled runs. In public repositories, scheduled workflows pause after 60 days without repository activity. Re-enable them under **Actions** if that happens.
- Moderation: lock an issue to stop comments, or use **Settings → Moderation options → Interaction limits**.
- Workflow logs in public repositories are public. The sync never logs credentials, Jira keys, JQL or Jira error texts.
