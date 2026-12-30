# Review model changes and monthly costs

Compare two separate source trees using the same public prices. The monitor reads files as text. It never installs dependencies, runs the checked-out app, sends prompts or calls an inference endpoint.

```sh
reduce-ai-costs monitor --base ../base --root ../head
reduce-ai-costs monitor --base ../base --root ../head --usage ../base/ai-usage.json --json
reduce-ai-costs monitor --root . --usage ai-usage.json --budget-usd 500
```

From a trusted checkout of this repository, use `node bin.mjs monitor` with the same arguments. By default, the only network request is an anonymous GET for the entire [public model catalog](https://api.cheaperinference.com/public/models). Add `--catalog prices.json` to compare against a local snapshot offline.

## Read the report

The unit comparison prices an illustrative basket of **one million input tokens and 250,000 output tokens** at public base rates. Both revisions use the same price snapshot. A row shows the old and proposed cost of that basket. This isolates model changes from changes in the price feed. A question mark indicates missing data or unverified compatibility.

The scanner matches calls by file, provider, SDK, endpoint and route. A unique substitution in that group is a change. A moved file, different endpoint or ambiguous substitution produces separate additions and removals. The Markdown summary shows up to 100 changed rows. Use `--json` locally for all rows, including unchanged calls and compatibility issues.

Monthly estimates require [normalized usage JSON](../skills/reduce-ai-costs/references/usage.md). Supply usage for the base revision in a comparison, or the current checkout in a recurring review. For example, a 30-day export for a single call could contain the following data.

```json
{
  "days": 30,
  "models": [
    {"path":"src/chat.ts","endpoint":"chat","model":"gpt-5.4-mini","input":12000000,"output":2000000}
  ]
}
```

- Give each model's token counts once. If several calls use that model, split the totals by relative `path`, `endpoint`, `provider` or `line` to identify each call. For `requests`, include the number of days represented. The monitor scales periods to 30 days.
- This scenario holds request volumes constant and uses list rates for both revisions, even if `current_usd` is present. Run the normal audit to compare against actual spend. Traffic, negotiated rates, context tiers and changes in output length can change the bill.
- A monthly total is withheld when calls are added or removed, usage is missing or ambiguous, or the scan or pricing is incomplete. An added call has no known traffic. A removed call may have moved elsewhere.
- `--budget-usd` checks the proposed or current monthly **provider list** total. Exit status 2 means the estimate is above the budget or cannot be verified. Invalid inputs and catalog errors exit 1. This check does not modify billing limits.

## Pull request workflow

Use separate clean checkouts and a trusted copy of the monitor. The example uses a published action by repository name. Pin action versions to reviewed commit SHAs in your workflows, especially before granting write access. Never execute a pull request's copy of the action or its installation scripts.

```yaml
name: Review AI model costs
on: pull_request
permissions:
  contents: read
jobs:
  costs:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v6
        with:
          ref: ${{ github.event.pull_request.base.sha }}
          path: base
          persist-credentials: false
      - uses: actions/checkout@v6
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          path: head
          persist-credentials: false
      - uses: cheaper-inference/reduce-ai-costs@v1.4.0
        with:
          base: base
          root: head
```

The action writes a GitHub step summary and emits a warning when a matched route costs more at provider list rates. A saving elsewhere cannot cancel the warning. With trusted usage, it compares monthly costs at the same volume. Otherwise, it uses the standard token basket.

To block increases, add `fail-on-increase: 'true'` under `with` alongside `base` and `root`. The CLI equivalent is `reduce-ai-costs monitor --base ../base --root ../head --fail-on-increase`. In this mode exit status 2 signals an increase or an inconclusive comparison, for example an added route without a baseline. Leave the option off for a review-only check.

All input paths are workspace-relative. Optional `catalog` and `usage` input files must be regular JSON files up to 32 MiB. Keep them on the trusted base side, for example `usage: base/ai-usage.json`. Never commit private exports. The report includes model IDs, relative file names and any supplied cost estimates. Only include data suitable for the repository's audience.

### Optional PR comments

For a trusted internal repository, grant the job `pull-requests: write` alongside `contents: read`. Restrict the write-enabled job to trusted contributors in the same repository. Use a normal `pull_request` workflow and add these inputs to the monitor step.

```yaml
          comment: 'true'
          github-token: ${{ github.token }}
```

Only supply the token to that step. The action posts one new comment per opted-in run on GitHub.com. It skips comments for forks, authors outside the owner, member or collaborator roles, and events other than `pull_request`. Keep the read-only summary for external contributions. Do not use `pull_request_target` to gain write permissions.

## Weekly budget review

This example reprices the same approved traffic export each Monday at 09:00 UTC. Refresh the aggregate export through your own trusted reporting job to monitor changes in volume too. A failed budget check appears as a failed workflow run.

```yaml
name: Weekly AI budget
on:
  schedule:
    - cron: '0 9 * * 1'
  workflow_dispatch:
permissions:
  contents: read
jobs:
  costs:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: cheaper-inference/reduce-ai-costs@v1.4.0
        with:
          root: .
          usage: ai-usage.json
          budget-usd: '500'
```
