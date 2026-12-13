# Automatic News and Events drafts

Updated **2026-12-12** for shared production Supabase project **`apbmaxmpvkaltywewlsh`**. The user approved the prepared database setup, and migrations `20261213002045_source_concept_chain_readers` and `20261213002050_shared_source_concept_drafts` were applied and verified read-only. A password-free browser-session worker is **implemented locally and build/mock-verified**. It uses the current Admin session, without worker email/password or GitHub secrets. The optional cloud runner/workflow remains **not active remotely** and cloud shipping is paused. No worker account/secrets, chain assignments, drafts, model calls or scheduled runs were created by schema setup.

Choose an **Events prompt chain** and an **Articles prompt chain** in Admin and save the choices there to enable configured automatic drafting after the worker is configured. These are saved, editable text-only Prompt Studio chains. Each source uses its kind's selected chain to choose saved images and captions, and the results are saved as review drafts. The worker does not run a second caption chain, analyze image descriptions again, or publish a meme. Ready sources without an existing current draft are processed automatically.

There is **no ten-draft daily cap**. Studio's source-concept service does not apply the unrelated canonical caption-set allowance. The [workflow](../.github/workflows/source-drafts.yml) checks every five minutes and the [runner](../scripts/generate-source-drafts.mjs) processes available sources serially until the database reports no work. A run yields after 50 minutes or 1,000 requests; these execution bounds leave work for the next run rather than imposing a daily quota. GitHub schedules may start late and run from the repository's default branch. Workflow concurrency prevents overlapping workflow executions; database source locks and leases also protect against other workers or manual requests. See [GitHub's scheduling reference](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule).

The worker uses one authenticated `POST /api/source-drafts/job` request per source. It verifies the JWT and existing Admin role, then claims durable work before calling Studio. Finalization checks the lease, source facts, and saved image versions before saving. Failed or ambiguous requests stop the runner and are not automatically replayed in that run. Other saved drafts remain available. Database retry/lease rules determine whether later runs can claim unfinished work, with at most three generation attempts per source content hash. Explicit regeneration replaces that source's existing draft state; if it fails, a failed state appears and the earlier options are no longer reviewable until another attempt succeeds.

The runner authenticates with an **existing Admin account** and a publishable key. Its short-lived JWT stays in memory; it uses no service-role key and does not change Auth accounts or roles. Automatic drafts use the shared Admin review contract, so the runner account can differ from the Admin who later reviews and publishes. A Google-only account needs password sign-in provisioned separately before it can be used unattended. Interactive Admin actions continue to use the existing browser session.

## Password-free browser-session option — implemented locally

Choose and save the **Events prompt chain** and **Articles prompt chain** in Admin and enable automatic drafting. The global Admin worker uses that tab's existing authenticated session and CSRF protection to call `POST /api/source-drafts/run` and drain queued sources. No extra login, password, GitHub secret, service-role key, or database migration is required for this option. It does not choose the assignments on the user's behalf.

An Admin tab must stay open and the browser must allow its work to run. Browser closure, a sleeping Mac, or browser background throttling stops a reliable execution guarantee. Saved drafts and durable database claims survive interruptions; this option does not promise closed-browser or 24/7 scheduling. The Admin production build and all 160 mocked tests pass, including eight runner checks; Studio build/172 tests also pass. Earlier Chrome verification confirmed enabled selectors and successful signed-in reads; the final worker UI attempt was blocked by `cgWindowNotFound`. No live AI/draft execution has been verified.

## Optional cloud runner — not active

The five-minute workflow and password-authenticated runner below are an optional route for operation independent of an open Admin tab. They are not required for the local browser-session option and remain unpublished/paused. No remote code, workflow, environment or credential changes have been made.

## Optional cloud activation

1. Database setup is complete: the approved migrations were applied to the named production project in order: [`20261213002045_source_concept_chain_readers`](../../HumorProject_personal/supabase/migrations/20261213002045_source_concept_chain_readers.sql), then [`20261213002050_shared_source_concept_drafts`](../../HumorProject_personal/supabase/migrations/20261213002050_shared_source_concept_drafts.sql). Both were verified read-only. The installed schema alone does not start the worker or save prompt choices.
2. Deploy Prompt Studio's saved-chain service, then deploy Admin's configuration/review APIs and `/api/source-drafts/job` worker.
3. Save the two chain choices and enable automatic drafting in Admin.
4. Put the workflow and runner on the **Admin repository's default branch**, enable Actions, and configure these five Actions secrets:

| Secret name | Purpose |
| --- | --- |
| `SOURCE_DRAFT_JOB_URL` | Deployed Admin endpoint ending in `/api/source-drafts/job`. |
| `SUPABASE_URL` | The shared project's Supabase origin. |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable or legacy anonymous key; privileged keys are rejected. |
| `SOURCE_DRAFT_ADMIN_EMAIL` | Existing Admin account with password sign-in. |
| `SOURCE_DRAFT_ADMIN_PASSWORD` | That account's password, stored only as a secret. |

Preparing local files does not publish or enable the workflow. An actual run uses paid AI and writes review drafts through the approved database functions. It never publishes automatically.

## Optional password-authenticated runner on a Mac

Use Node.js 22 or later. Export the same five variables in the current shell, then run from the Admin repository:

```sh
node scripts/generate-source-drafts.mjs
```

This drains currently available work once. For repeated checks while the Mac and terminal remain running:

```sh
node scripts/generate-source-drafts.mjs --watch
```

Watch mode waits five minutes after each drain. Stop it with Ctrl+C. A failure stops watching so an unknown outcome is not silently replayed; inspect the server logs before restarting. Database leases protect partially completed work after an interruption. Production URLs require HTTPS; localhost HTTP is accepted for local development. Credentials and sessions are not written to disk or printed in progress logs.

The runner and worker tests use mocked Auth, database, and Studio responses. These checks do not create live drafts or verify a deployed schedule.
