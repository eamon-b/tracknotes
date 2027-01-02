# Deploys and scheduled jobs in GitHub Actions

Five workflows deploy or publish from `main` after a merge, so none of these is a manual step any more.
The site is not among them: Vercel builds `main` on push.

| Workflow | Runs on a push to `main` that changes | Does | Environment |
| --- | --- | --- | --- |
| `deploy-comments-api.yml` | `workers/comments-api/**`, `src/lib/**` (the worker bundles `@lib`) | tests and `tsc`, `migrate:remote`, `deploy`, then `scripts/probe-comments-api.sh` | `production` |
| `deploy-tile-workers.yml` | `contours/worker/**` | the worker's tests and `tsc`, `wrangler deploy` (tiles.contour-map-tiles.net) and `wrangler deploy --env app` (tiles.tracknotes.info), then both `/health` | `production` |
| `publish-trail-data.yml` | `mobile/assets/trails/**` | a dry run of `publish:trail-data`, then the publish and `--check` | `production-data` |
| `upload-descriptions.yml` | `data/trails/*/descriptions.json` | a dry run of `upload:descriptions` against the live API, then the upload, unless it would undo a live edit | `production-data` |
| `deploy-contours-site.yml` | `contours/site/**` | `wrangler pages deploy` to the `aus-contour-tiles` Pages project (contour-map-tiles.net), then checks the page answers; it installs only wrangler, at the version the root lockfile resolves, with no install scripts | `production` |

Separately, `staging-comments-api.yml` (build, no secrets) and `staging-comments-api-deploy.yml` (deploy) put a same-repo PR that touches `workers/comments-api/**` or `src/lib/**` on the **staging** comments API (its own Worker, D1 and R2; `docs/architecture/workers.md`, "staging") with the staging-only secrets below, never production's.

Each workflow in the table also has *Run workflow* (Actions → the workflow), for a re-deploy or a first run;
it runs from `main` only.
The staging build's *Run workflow* takes any branch (its deploy follows).
A change to one of their workflow files alone does not trigger it: use *Run workflow* to try one.

## How they behave

The workers deploy without a reviewer: the same tests as the *Tests* workflow run first, in the deploy job, and an unapplied migration or an undeployed route is the failure this exists to prevent (#141).
Trail data and descriptions reach every installed app, and they deploy without a reviewer too: the PR is reviewed before it merges, so the merge is the approval (the owner's decision, 2026-11-30, after approvals kept being missed).
Each data workflow's `plan` job runs the dry run without credentials and puts it in the run's summary, and the `publish` or `upload` job follows it straight away;
nothing to publish means no `publish` job.
A trail that should not reach installed apps yet is held by the repository variable `HOLD_TRAILS` (Settings → Secrets and variables → Actions → Variables; space-separated trail ids, passed as `--hold` to every push run), or by `hold` on a manual run.
An *Upload descriptions* plan with any line marked `!` (`! replaces a live edit`, `! undoes a live clear`) stops the run in `plan`, red, with nothing sent: each such line is a live edit made on `admin-descriptions.html` that `descriptions.json` does not match (`docs/waypoint-editor.md`), which the upload would overwrite.
Commit the live edit to the file and merge, or, to overwrite it on purpose, *Run workflow* with `overwrite_live_edits` ticked.
A `replaces uploaded text` line is the ordinary case, a newer `descriptions.json` replacing what the last upload sent, and needs nothing: a routine edit raises no warning.
A `mark as uploaded` line re-sends a committed live edit's text unchanged, so that the API records it as uploaded; no phone downloads it again, and a run with nothing else to send still runs `upload` for it.
`upload` sends what that plan showed and nothing it did not.
The `plan` job hands `upload` the live edits it marked `!` (per trail, the waypoint id and the row's timestamp, as a job output), and `upload` undoes those and no other (`--acknowledged-live`).
A live edit made or changed after the plan was read is left as it is: that row is not written, every other row is sent, and the run fails (the script exits 2) with an error naming the waypoint.
The same holds in the seconds between the upload's read of the live set and each write: every PUT names the version of the row it read (`ifUpdatedAt`), the API refuses one over a row that has changed since (409), and the script reports what the row now holds without retrying.
So a failed *Upload descriptions* run means some descriptions were not sent, never that a live edit was overwritten unseen.
To finish it, commit the live edit to `descriptions.json`, or *Run workflow* with `overwrite_live_edits` ticked so a new plan shows it and sends the file's text.
*Re-run failed jobs* re-runs `upload` with the old plan's list, so it refuses the same rows again.
A warning that live edits could not be checked ("Live edits not checked") means the comments API does not say that it records where a synced text came from and refuses a stale write: the worker that does (migration `0012`) is not deployed, so let *Deploy comments API* finish and re-run this workflow.
Until then the run sends nothing: against such an API the upload refuses to write at all and the run fails (the script exits 1), because it could neither tell a live edit from uploaded text nor keep from replacing a row edited after it read it.
The API says which it is in its descriptions read (`writeFeatures`: `source` and `ifUpdatedAt`), so nothing is inferred from the rows.
The live description editor (`admin-descriptions.html`) reads the same field and is read-only without it: Vercel deploys the page on merge, while a live edit is safe only once *Deploy comments API*'s `deploy` job has succeeded on a `main` that includes the worker change.
Until then the page says "the comments API has not been deployed with description provenance yet" and offers no edit, so nobody has to remember to hold off.

A run deploys `main` as it is when the run starts, not the commit that triggered it.
Its first job reads `main`'s head (the GitHub API) and checks that out: a run that queued behind another, or a re-run of an old one, deploys the newest code rather than putting older code back, and a merge after it that did not touch the trigger paths (so started no run of its own) cannot leave it undeployed.
Its summary names the commit it deployed, and a run whose `main` has moved on says so there and in a notice.
The data workflows pass the commit their `plan` job resolved to the `publish` or `upload` job, so what is sent is exactly what was planned.
Runs of one workflow never overlap (`concurrency`, not cancelled in progress); a newer queued run replaces an older queued one, which is fine, since it deploys a `main` that includes it.
A replaced staging run is different: it means another branch deployed after it, so re-run it to put your branch back on staging.
`publish:trail-data` also re-checks its own guards against the live catalog at publish time (a rollback, a checkout that does not contain the live publish's commit, a dropped trail), so a run that queued behind another cannot publish over a newer publish.
Its `plan` job first rebuilds the trail data (`sync:te-araroa`, `build:trails`, `build:mobile-trails`) and fails if that changes anything, since those guards compare against the live catalog, not against the sources.
Its `publish` job runs the same rebuild before it publishes: the full-resolution track files it uploads are built, not committed (`docs/trail-data-updates.md`, "The full-resolution track file").
To hold a trail back from publishing (a new trail not ready for every installed app, #289), add its id to `HOLD_TRAILS` before merging the change that adds it; remove it, and *Run workflow*, to publish it.
A held id the committed index does not list is refused, so take a trail out of `HOLD_TRAILS` when it leaves the index.

Every merge that touches `src/lib/` redeploys the comments API (and runs `migrate:remote`, usually a no-op), since the worker bundles `@lib`; most of those deploys change nothing, and are not a fault.

**Migrations are additive.**
*Deploy comments API* applies pending migrations and then deploys, so between the two the running worker is the old code on the new schema.
Every migration must keep the deployed worker working: add tables, columns and indexes (expand), and remove what the old code reads only in a later release, once no deployed worker reads it (contract).
The deploy job refuses any pending migration that drops or renames anything (a SQLite table rebuild, as `0008` was, does both), and the run fails before applying it.
It also fails, before applying anything, when two migrations share a number (`scripts/check-worker-migrations.ts`; `docs/architecture/workers.md`, "comment and waypoint review").
Apply such a migration by hand, at a moment you choose: from `main`, `cd workers/comments-api && npm run migrate:remote && npm run deploy`, then `scripts/probe-comments-api.sh`, then re-run the workflow, which then finds nothing to apply.
`0016_plans_several_per_trail.sql` (#400, a `DROP INDEX`) is one, and it is applied to production **before** the PR that brings it merges: the website goes live on merge, and against the old index its New, Duplicate and "Copy to my plans" make plans the API refuses as `plan_exists`.
The worker deployed before #400 runs unchanged on the new schema (its own check still allows one live plan per trail), so applying it early costs nothing: from the PR branch, `cd workers/comments-api && npm run migrate:remote`, and the merge's *Deploy comments API* run then finds it applied and deploys.
The drop is safe in that direction only: once an account holds two live plans on a trail, a worker from before #400 answers `plan_exists` to every write on that trail (it checks on each PUT, updates included), so do not roll the worker back past #400 after that (`docs/architecture/workers.md`, "Several plans per trail").

Credentials are passed only to the steps that call Cloudflare or the API, never to `npm ci` or the tests.

What still needs a person:

- A failed run. The *Deploy comments API* summary lists the probes; a probe that fails after a deploy means the deploy happened but a route is missing.
  *Deploy tile workers* deploys the dataset's Worker and then the app's, with no rollback: if the second fails, the two run different code until a re-run succeeds.
- A destructive migration (above), applied by hand.
- When a migration adds routes, add a probe to `scripts/probe-comments-api.sh`.
- A red *Upload descriptions* run stopped by a live edit (above).
- A worker change and the description or trail data change that needs it: merge the worker change first, and the data change only once *Deploy comments API*'s `deploy` job has succeeded, since the workflows run side by side.

## Scheduled jobs

These run on a schedule (UTC), and each has *Run workflow* too.
A failed scheduled run emails whoever last changed its schedule, so a red run is the reminder.

| Workflow | When | Does | Needs a person when |
| --- | --- | --- | --- |
| `moderation-queue.yml` | daily | counts the reported or flagged posts waiting for an admin (`scripts/moderation-queue.ts`, the rule the moderation page highlights with, `@lib/moderation-attention`), and fails while any wait, so the alert is GitHub's failed-run email (private: the repository and its issues are public, so it posts nowhere, and its summary has counts only). It reads the comments API's counts-only route (`GET /v1/admin/moderation/counts`) with its own read-only token, never the admin token, installs nothing (`node scripts/moderation-queue.ts`, on Node's type stripping), and its token sits in its own `moderation` environment | it is red: decide them on the moderation page |
| `closure-check.yml` | nightly | compares what DOC lists for the tracks, huts and campsites on our New Zealand trails with `data/closure-baseline.json`, and lists the dated closure sentences of every trail (`scripts/check-closures.ts`); on a new finding it creates or updates the one issue *Trail closures to recheck*, and it changes nothing else ("Closure check" below) | the issue has something new: recheck each finding against its source. It is red: a source could not be read, so it was not checked |
| `te-araroa-data.yml` | weekly, Tuesday | when te-araroa-data's `main` has moved past the commit `package-lock.json` pins, runs `npm update te-araroa-data` and the trail rebuild, and opens or updates a PR from `automation/te-araroa-data`. It does nothing while that branch already takes the latest build, and fails rather than overwrite a commit someone else added to the branch. Its token is used for the push alone, never stored in the checkout | the PR is open: review the rebuilt Te Araroa data, add the `data/waypoint-ids.json` migration if upstream changed a waypoint's `type`, and merge it (*Publish trail data* follows) |
| `r2-cleanup.yml` | weekly, Thursday | dry runs of `cleanup:tiles` (superseded pack files) and `cleanup:tiles -- --trail-data` (superseded trail files), listed in the summary | to delete: *Run workflow* with `delete` ticked, which deletes with no further approval; the delete job shares *Publish trail data*'s `publish-trail-data` concurrency group, so it never runs alongside a publish (a queued publish waits behind it, and the other way round). It re-plans against the bucket before deleting, and re-reads the live catalog before each trail file, keeping one a publish has meanwhile listed again |
| `tile-packs.yml` | weekly, Monday (and when the bundled trail list changes) | `npm run check:tile-packs` on a change: every bundled trail has a good offline pack on the tile host, and so does every NZ Topo50 pack once uploaded; the weekly run is every check in `e2e-tile-check.mjs` (also the contour Worker's `/health`, z14/z15 tiles and the `contours` alias), and checks the published over-the-air trail data matches `main` | it is red: a pack is missing or bad (`build:tiles`, `upload:tiles`; Topo50: `docs/topo50-packs.md`), the contour Worker or an archive is unhealthy (`contours/README.md`), or a trail-data change reached `main` unpublished (`docs/trail-data-updates.md`) |
| `dependency-audit.yml` | monthly, the 3rd | `npm run audit:deps` (`npm audit` over all four packages, failing only on a high or critical advisory with a non-breaking fix), and under `mobile/` `npx expo install --check` and `npx expo-doctor` | it is red: `npm audit fix`, or `npx expo install --fix` in `mobile/` then the device check in `mobile/CLAUDE.md` |

Dependabot (`.github/dependabot.yml`) opens update PRs monthly: one grouped PR per package for minor and patch updates, one per major, and one for the Actions versions.
It leaves the Expo SDK's packages to `npx expo install`, and te-araroa-data and gpx-tools to their own updates.
Under `mobile/` the audit lists advisories whose only "fix" npm offers is an older Expo SDK (an advisory in `@expo/cli`) without failing: only the next SDK upgrade clears those.

## Closure check

*Closure check* finds what may have changed; a person decides what our text should say.
It reads the open/closed status in DOC's open tracks, huts and campsites layers (no key) and, with the `DOC_API_KEY` secret, DOC's alerts.
It sends DOC about six small requests a night, and downloads a layer again only once DOC has edited it (about weekly).

- **The issue.** The first finding creates it, and a later run edits it, with a comment only for findings it has not had.
  The notification is GitHub's own, and the bot assigns and mentions nobody, so it reaches the maintainer only if they watch the repository (*Watch* → *All Activity*, or *Custom* → *Issues*).
  Closing it acknowledges what it lists: it is reopened only for something new, or when a dated sentence has gone unchecked for another review interval or past the end of the month it names.
- **Dealing with a finding.** Recheck it against its source and correct the trail text by hand.
  Then run `npm run check:closures -- --accept` and commit `data/closure-baseline.json`, so later runs compare with what DOC lists now.
  Accept the alerts with `DOC_API_KEY` set as well; without it the baseline's alerts stay as they were.
  `--accept` records everything DOC lists, findings you have not dealt with included: drop those lines from the diff to keep them reported.
- **Dated sentences** ("As of December 2026 …") are due 60 days after the date they give (`--review-days`; a bare month counts from its 1st), or on the day they name ("closed until 10 March 2027").
  "Until March 2027" is due on 1 March, and again on 1 April if the sentence still stands;
  "until later in", "late" or "the end of" March 2027 is due on 1 April only.
  A sentence dated on or after the last day of the month it names has already looked past it, and is due by age.
  Updating the date in the text is what clears one.
- **Not checked is not "no change".** A source that fails is reported as not checked, with the time it was last read, its earlier findings stand, and the run is red after the issue step.
  Without the key the alerts are reported as not checked and the run stays green, until they have once been read: after that a missing key turns the run red.
  The last-read times are kept in the Actions cache; if GitHub evicts it, the baseline's date is given instead.
- **What it cannot see.** DOC's open data misses closures: it lists the Hump Ridge track as open while two of its viaducts are closed, and it can lag a reopening.
  No alert never means open.
  Only what the baseline holds stays watched when DOC redraws it away from our route.
  So a track DOC adds after the last `--accept`, or a finding not yet accepted, drops out if DOC then moves it: a finding leaves the issue without a comment, and a new track that closes and moves between two runs is never reported.
  Accepting now and then, even with nothing to fix, keeps that gap small.
  For the trails outside DOC's network (Australia, the CDT, Shikoku, the Three Passes) it only ages our own sentences, and a closure written without a date is not seen at all.

To add DOC's alerts:

1. Use a key from <https://api.doc.govt.nz> that is subscribed to the Tracks, Huts and Campsites APIs (the portal's *APIs* page, *Subscribe*).
2. Settings → Environments → `closures` (the first run creates it, or *New environment*): set *Deployment branches and tags* to `main` only, no reviewers, and add the environment secret `DOC_API_KEY`.
3. Actions → *Closure check* → *Run workflow*, and read the summary.

The alert endpoints' shape was taken from public clients of the API, not tried with a key: the run fails, naming the field, if DOC answers anything else.
The first run with the key lists every alert on our trails, since none has been accepted.
DOC says it will replace its API in the first quarter of 2027, which would turn this red.

## Setup

The environments are under Settings → Environments, and the repository secrets under Settings → Secrets and variables → Actions.
Restrict the *Deployment branches and tags* of `production`, `production-data`, `moderation`, `closures` and `staging` to `main`, so no other branch's workflow can read their secrets;
PR branches still reach staging, because its deploy job runs on `main` (`staging` below).

**`production`** (the workers and the contours site), no required reviewers:

- `CLOUDFLARE_API_TOKEN`: a token from Cloudflare's *Edit Cloudflare Workers* template, plus *Account → D1 → Edit* (migrations) and *Account → Cloudflare Pages → Edit* (the contours site), limited to the account, with zone resources `tracknotes.info` and `contour-map-tiles.net` (the Workers' custom domains).
- `CLOUDFLARE_ACCOUNT_ID`.

**`production-data`** (trail data, descriptions and *R2 cleanup*'s deletes), no required reviewers:

- `CLOUDFLARE_API_TOKEN`: a token with *Account → Workers R2 Storage → Edit*, limited to the account (`publish:trail-data` puts objects with `wrangler r2 object put`).
- `CLOUDFLARE_ACCOUNT_ID`.
- `TRACKNOTES_ADMIN_TOKEN`: the comments API's admin bearer token.
- `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`: an R2 API token's S3 keys with *Object Read & Write* on `tracknotes-data`, for *R2 cleanup*'s deletes.

**`moderation`** (the daily moderation check only), no required reviewers, and nothing in it but:

- `MODERATION_COUNTS_TOKEN`: the comments API's counts-only credential (issue #365), the same value as the worker secret of that name.
  It opens `GET /v1/admin/moderation/counts` and nothing else (no listing, restore, delete or ban), so this environment holds no admin token.
  Make one with `openssl rand -base64 48` (the worker refuses a secret under 32 characters), set it on the worker with `cd workers/comments-api && npx wrangler secret put MODERATION_COUNTS_TOKEN`, and put the same value here.
  Do both before the change that reads it reaches `main`: the secret is harmless on a worker without the route, while the other way round every daily run is red for setup, which looks the same as a real backlog.
  Delete `TRACKNOTES_ADMIN_TOKEN` from this environment only after the first green run on the counts route.
  If either is missing the daily check fails with `answered 401` (or `is not set`).
  To rotate it, put a new value on the worker and here together.
  It is kept out of `production`, whose deploy jobs run on every merge (Dependabot's included) after an `npm ci`, and the check itself installs no package.
  Only the counts reach GitHub's runner, never post text, names or reports;
  `docs/privacy-policy.md` says so, so keep it in step if the check changes.

**`closures`** (the nightly closure check only), no required reviewers:

- `DOC_API_KEY` (optional): a DOC API key, for the alerts ("Closure check" above).
  It is free and read-only, so little is at stake, but a repository secret is readable by every branch's workflows, and an environment costs one more setting, as for `moderation`.

**Repository secrets** (no environment, so scheduled runs need no approval):

- `CLOUDFLARE_ACCOUNT_ID`, for the R2 endpoint in *R2 cleanup*'s dry run.
- `R2_READ_ACCESS_KEY_ID` and `R2_READ_SECRET_ACCESS_KEY`: an R2 API token's S3 keys with *Object Read only* on `tracknotes-data`, for that dry run.
- `AUTOMATION_TOKEN` (optional): a fine-grained personal access token for this repository with *Contents* and *Pull requests* read and write. *Te Araroa data* pushes and opens its PR with it, so the PR runs CI. A PR opened with the workflow's own token runs no workflows, so without it the PR has no checks, and GitHub must be allowed to open it at all (Settings → Actions → General → *Allow GitHub Actions to create and approve pull requests*).

**`staging`** (the staging comments API).
Put its secrets and variables on the environment, not at repository level, so only jobs that name `staging` can read them.
Restrict its *Deployment branches and tags* to `main` as well: the deploy workflow runs on `workflow_run`, whose jobs run on `main` whatever branch was built, so a branch's own workflow that names `staging` is refused the token.
A repository-level copy of the token would be readable by every branch's workflows, which the split below exists to prevent.

- `CLOUDFLARE_STAGING_API_TOKEN`: its own token, never the production one, with *Account → Workers Scripts → Edit* and *Account → D1 → Edit*, no zone resources (staging is on `workers.dev`; add *Account → Account Settings → Read* if `wrangler deploy` asks for it).
- `CLOUDFLARE_ACCOUNT_ID`.
- Variable `STAGING_API_BASE_URL` (required to deploy): `https://tracknotes-comments-staging.<account subdomain>.workers.dev`, which the workflow probes.
- Optional variable `STAGING_SITE_BASE`: a preview origin for share links (the `staging` branch's alias, `docs/architecture/workers.md`, "Share links from previews").

Why the deploy is split in two: Cloudflare cannot limit a Workers or D1 token to one Worker or database, so in the production account this token could deploy over the production Worker and run SQL on the production D1.
So it never shares a job with a branch's code.
Building a branch is running its code: a branch can make the bundler read any file on the runner (a symlink to `/proc/self/environ` imported as text puts the job's environment, token included, inside the Worker, where the branch's code can serve it), and a `.env` file can point wrangler's API calls at another host.
The build workflow runs the branch with no secrets;
the deploy workflow holds the token, runs only `main`'s code (`workflow_run` always takes `main`'s copy of the file, so a PR that edits it changes nothing until it merges), takes every name and id from `main`'s `[env.staging]`, and only uploads the branch's bundle (`--no-bundle`) and applies its SQL, which reaches the staging D1 alone.
What it still trusts is `main` itself and wrangler, as the production deploy does.
Give the token an expiry you will notice, and replace it in the environment before then.
A personal `wrangler login` still works for anything run by hand.

## Running by hand

The commands in the runbooks still work from a checkout (`docs/mobile-test-build.md` "Full release", `docs/trail-data-updates.md`, `docs/architecture/build-scripts.md`).
Deploy production only from `main`, as the workflows do (staging from any branch: `docs/architecture/workers.md`, "staging").
