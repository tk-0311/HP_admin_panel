# Daily saved-image descriptions

The Admin repository's locally prepared [workflow](../.github/workflows/image-descriptions.yml) is configured to run the [unattended runner](../scripts/backfill-image-descriptions.mjs) at **3:00 AM America/New_York** each day after publication and activation. It has not been enabled remotely. GitHub's native timezone scheduling handles daylight saving time; scheduled starts can be delayed by GitHub. The workflow must be on this Admin repository's default branch, with Actions enabled. It is not activated merely by preparing these local files.

The runner signs in automatically through Supabase password authentication and sends the resulting short-lived user JWT to `POST /api/image-descriptions/backfill`. It uses a publishable key, never a service-role key, and keeps the session only in memory. The account must already be an Admin; the runner cannot create accounts, grant roles, or bypass Admin authorization. Browser/Google sign-in is not required for each scheduled run.

The approved database migration `20261211202734_shared_image_descriptions_and_daily_jobs` was applied and verified read-only in production project `apbmaxmpvkaltywewlsh` on **2026-12-11**: five RLS-protected tables, nine functions, seven indexes, intended grants/security/constraints, and zero rows in all five tables immediately after application. Schema application itself performed no description generation or signing-key initialization. A separately authorized one-time fill was subsequently started through the signed-in Admin interface using the local services described below. App/endpoint and workflow changes remain local and undeployed. See the [cache deployment contract](image-description-cache.md) for migration provenance and RPC details; completed runtime results belong in the affected `datastructure.md` change logs.

## Run from the Admin image library

Open **Images** in an existing signed-in Admin session, select the **caption-images** bucket, and click **Fill missing descriptions**. Keep the page open to see aggregate progress. This path uses the existing browser session; no job email/password or additional Google sign-in is needed.

The button calls `POST /api/image-descriptions/run` with the session's CSRF token and an empty JSON object. The server verifies Admin access and CSRF, obtains the existing JWT in server memory, and delegates to the same bearer-authenticated backfill worker. Responses contain aggregate progress only; the JWT is never returned to the browser. The worker initializes the purpose-derived cache signing key through the guarded Admin RPC when needed.

The manual interface makes at most 100 one-image requests and shares the database's **100-claim limit per America/New_York calendar date** with scheduled or overlapping runs. It stops when no work can be claimed, after the first failed image, or after a rejected/ambiguous request. Saved results remain available; progress and the stop reason stay visible. It does not automatically replay a failed or timed-out request. This first-failure stop applies to the image-library button; the unattended runner below continues other eligible images after a recorded image failure.

For the authorized local one-time fill, Admin uses `http://localhost:4300` and Prompt Studio uses port 4400, with Admin's process environment set to `PROMPT_CHAIN_URL=http://127.0.0.1:4400`. The local endpoints still use the shared production project. Selecting the local Studio origin does not deploy either app or publish, activate, or modify the remote daily workflow.

## Configure the unattended workflow

Configure these Actions secrets on the **HP Admin Panel repository** after deploying the Admin/Prompt Studio endpoints and performing authorized Admin signing-key initialization:

| Secret | Value |
| --- | --- |
| `IMAGE_DESCRIPTION_JOB_URL` | `https://YOUR-ADMIN-HOST/api/image-descriptions/backfill` |
| `SUPABASE_URL` | The shared project's Supabase origin |
| `SUPABASE_PUBLISHABLE_KEY` | The project's publishable key or legacy anon key |
| `IMAGE_DESCRIPTION_ADMIN_EMAIL` | Existing authorized Admin account email |
| `IMAGE_DESCRIPTION_ADMIN_PASSWORD` | That account's Supabase Auth password |

Store credentials in Actions secrets, not this file or a committed environment file. The job endpoint and Supabase origin must use HTTPS; loopback HTTP is supported for local development. Redirects are rejected to avoid forwarding credentials to another destination. A Google-only account needs password sign-in provisioned separately; these files do not change Auth accounts or roles.

Each request handles at most one saved image and returns only aggregate progress. The database is responsible for the global limit of **100 claims per New York calendar date**, including overlapping runs and manual retries. The runner adds a 100-request bound. Cache hits do not invoke Gemini. Missing descriptions use the configured Gemini 3.1 Flash-Lite description service, then save results for both Personal and Admin to reuse.

The workflow has a 60-minute limit; if it stops early, committed descriptions remain saved. Network timeouts, failed server responses, and unknown outcomes are not automatically replayed by the runner. Expired/rejected JWTs are refreshed once without persisting credentials or sessions. A manual workflow run uses the same database budget and claim protections. Image failures are counted, other eligible images continue, and the workflow ends as failed if any image failed so that the error is visible in Actions.

For a local run, export the same five variables into the shell and run:

```sh
node scripts/backfill-image-descriptions.mjs
```

Schema activation did not execute this runner or authorize an unbounded backfill. A production run requires the deployed endpoints, initialized signing configuration, authorized Admin credentials, and the applicable description-job write scope. The script performs real model calls and writes descriptions through the Admin endpoint when run; its database daily limit remains 100 claims. It does not publish memes.

Verification uses mocked HTTP responses; no real Auth, database, Storage, or Gemini requests are made by the runner tests. Current scheduling reference: [GitHub workflow schedule syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule).
