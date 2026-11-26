# Trailframe Run

A GitHub Action that runs a saved [Trailframe](https://trailframe.dev) app in
Trailframe's cloud from your workflow. Trailframe explores your product in a real
browser and drafts help articles with a screenshot for every step. The run and its
drafts show up in Trailframe, marked as CI and linked back to the workflow run, ready
for review.

It's a GitHub **Action**, a step in your own workflow. It isn't a GitHub App: there's
nothing to install on your organisation, and it needs no GitHub permissions. "App" in
its inputs means the app you set up in Trailframe: your product's URL and how to sign
in to it.

```yaml
name: Help articles

on:
  release:
    types: [published]
  schedule:
    - cron: '0 6 * * 1' # Mondays, 06:00 UTC
  workflow_dispatch:

jobs:
  explore:
    runs-on: ubuntu-latest
    steps:
      - uses: trailframe/run-action@v1
        with:
          app-id: app_0123456789abcdef
          api-key: ${{ secrets.TRAILFRAME_API_KEY }}
```

## Before you start

1. **An app in Trailframe without sign-in.** Trailframe's cloud only explores what
   anyone can open. For an app that signs in with a username and password, run the
   Trailframe CLI or Docker image in your workflow instead. The credentials then stay
   in your CI secrets. Its page in Trailframe has the command under **Set up CI**.
2. **An API key.** Create one under **Settings → API keys** in Trailframe and save it
   as a repository or organisation secret, for example `TRAILFRAME_API_KEY`. The key
   belongs to one workspace, so use an App ID from that workspace.
3. **The App ID**, from the app's page in Trailframe (`app_…`).

## How often to run it

On a schedule, or once per release, works well. Running it on every push isn't
recommended yet: each run that sees a change sends that article back to review, so
frequent runs mean reviewing the same articles again. Stable articles across runs are
on the way.

## Inputs

| Input | Default | |
| --- | --- | --- |
| `app-id` | | **Required.** The App ID. |
| `api-key` | | **Required.** A Trailframe API key, from a secret. |
| `api-url` | `https://api.trailframe.dev` | The Trailframe API. |
| `wait` | `true` | Wait for the run to finish. `false` starts it and moves on. |
| `timeout-minutes` | `30` | How long to wait before giving up. |
| `fail-on` | `failed` | When to fail the step: `failed` (the run failed or was cancelled), `partial` (also when it stopped early at a limit), `needs-review` (also when drafts were flagged), or `never`. |
| `cancel-on-timeout` | `true` | Cancel the run in Trailframe when the wait times out or the workflow is cancelled. |

## Outputs

| Output | |
| --- | --- |
| `run-id` | The run's ID. |
| `run-url` | The run's page in Trailframe. |
| `state` | `completed`, `partial`, `failed` or `cancelled` (or `queued` with `wait: false`). |
| `articles` | Articles the run wrote. |
| `flagged` | Articles flagged for review. |

The step also writes a job summary with the run's status, its counts and a link to
review the drafts.

```yaml
      - uses: trailframe/run-action@v1
        id: trailframe
        with:
          app-id: app_0123456789abcdef
          api-key: ${{ secrets.TRAILFRAME_API_KEY }}
      - run: echo "Wrote ${{ steps.trailframe.outputs.articles }} articles: ${{ steps.trailframe.outputs.run-url }}"
```

## What it sends

- **To Trailframe:** a request to start a run of the app, with the API key.
- **Workflow details, so the run links back to it:** the repository, commit SHA, ref,
  workflow name and the workflow run's URL.

It never sends `GITHUB_TOKEN` or any other secret, and it masks the API key in the
log.

## Development

No dependencies: `npm test` runs the tests with Node's own test runner. Releases are
tagged `v1.x.y`, and the `v1` tag moves to the latest `v1` release.

## License

[MIT](LICENSE)
