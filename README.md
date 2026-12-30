# Reduce AI Costs

Find which OpenAI and Anthropic calls would cost less on [Cheaper Inference](https://www.cheaperinference.com) while keeping the same models. Compare your bill, preview a change in one file, then measure the result.

**[Try the calculator](https://cheaper-inference.github.io/reduce-ai-costs/)** · **[Explore an example report](https://cheaper-inference.github.io/reduce-ai-costs/#example)** · [Install the skill](#install-the-skill)

## Which calls should you switch?

Here’s a fictional monthly bill for two files using the same model. Checkout already gets a discount.

| File | Current bill | Cheaper Inference estimate | Recommendation |
| --- | ---: | ---: | --- |
| `support.py` | $3,000 | $2,100 | Switch and save $900 |
| `checkout.py` | $6,000 | $7,560 | Keep the current provider |

**Switching support alone saves $900 a month.** The bill drops from $9,000 to $8,100. Switching both would cost $660 more than today. [Toggle the two files yourself.](https://cheaper-inference.github.io/reduce-ai-costs/#example)

## Install and run

Run a one-time audit from your project with Node.js 18.3+ and npm. No account or API key required.

```sh
npx --yes https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.4.0
```

The audit reads source as text, checks for a local usage export and downloads the [public price list](https://api.cheaperinference.com/public/models) once. Your code, usage and model names stay local. The audit never runs your app or sends inference requests.

For repeat use, [install the CLI](docs/distribution.md#install-a-pinned-release) with npm or [Python](#python).

```sh
npm install -g https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.4.0
```

| What you have | What to run |
| --- | --- |
| Just the code | `reduce-ai-costs` finds model calls and shows unit prices. |
| One model and monthly list spend | `reduce-ai-costs estimate --model gpt-5.4-mini --spend 1000` estimates a range. |
| A billing export | `reduce-ai-costs --usage usage.csv --html ai-costs.html` saves a local report by route. |
| A project with no export | [Record token counts](#measure-your-own-traffic) with your existing SDK. |
| Code and a usage log | `reduce-ai-costs save --usage ai-usage.jsonl` previews eligible changes. |

Run `reduce-ai-costs --demo` for a separate [offline example](examples/shop). Use `--scan-only` for offline discovery or `--catalog FILE` to supply prices locally.

## Compare your own bill

Use one project and period. Include discounts in `current_usd`, the actual token charge for a row. When that field is absent, the comparison can use reference list prices. Keep ordinary input, cached reads and cache writes separate.

- [CSV, JSON and JSONL](skills/reduce-ai-costs/references/imports.md) support OpenAI, Anthropic, OpenRouter, Langfuse and OmniRoute. When formats overlap, confirm the source. For an OpenAI bill with ambiguous `cost_usd` columns, use `--usage usage.csv --format openai`.
- [Normalized usage](skills/reduce-ai-costs/references/usage.md) can include a project-relative `path` and endpoint to separate callers of the same model. Use `--usage-template` to start. Aggregate model totals default to one month.
- [Scoped provider reads](skills/reduce-ai-costs/references/connect.md) require separate credentials. [Local SQLite](skills/reduce-ai-costs/references/sqlite.md) requires Node.js 22.13+.

The report shows how much known spend it could compare and which requests it excluded. The scanner recognizes common JS, TS and Python SDK patterns, including selected Vercel AI SDK, LangChain and shared-client calls. Use `--model-map FILE` for dynamic IDs. A price comparison alone cannot establish which file to edit or whether a model will work in production.

For long prompts, retries, duplicate calls and agent loops, the audit shows sample evidence and experiments where possible. These can overlap. Keep them separate from routing savings.

**Sharing a report?** Local HTML can include file paths. `--share-html summary.html` removes model names and code locations. The calculator can also download a text summary. Both still show costs.

## Preview and apply a switch

```sh
reduce-ai-costs save --usage ai-usage.jsonl
```

Review the diff and skipped files. Only supported, clearly attributed direct SDK clients with lower estimated costs qualify. Reuse the preview’s usage, format, period and model map options when applying a change. Replace the example model and path with your selection.

```sh
reduce-ai-costs save --usage ai-usage.jsonl --model gpt-5.4-mini --file support.py --apply
git diff
```

**The original provider stays active by default.** Test the change and check model quality, tools, caching, privacy and pricing. To run an approved pilot, set a separate `CHEAPER_INFERENCE_API_KEY` and `CHEAPER_INFERENCE_ENABLED=1` on one test worker and restart it. This enables all patched clients in that process. Unset the flag and restart to roll back.

[How eligibility works](skills/reduce-ai-costs/references/save.md) · [Manual migration and draft PRs](skills/reduce-ai-costs/references/migrate.md)

## Test a model before funding an account

Where available, the audit also links to an optional $1 benchmark credit for eligible accounts. After browser approval, three fixed prompts test chat, streaming and tool calls. Paid use requires separate approval. [Check trial availability](https://api.cheaperinference.com/public/agent-benchmark) or [use a coding agent](skills/reduce-ai-costs/references/next-steps.md#try-the-model-with-benchmark-credits).

Local cost replay is free. The separate [paid synthetic benchmark](skills/reduce-ai-costs/references/benchmark.md) only sends requests with `--live`.

## Measure your own traffic

If you have no export, add a local recorder to your server. Keep `ai-usage*.jsonl` out of version control. The default recorder stores provider, endpoint, model ID and token counts. Your usual calls still incur charges. The recorder makes no extra requests.

### Node.js and TypeScript

Install the library in your app so it can import the recorder.

```sh
npm install https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.4.0
```

```js
import { trackUsage } from 'reduce-ai-costs';

trackUsage(client); // Your existing OpenAI or Anthropic client
```

See [Node.js coverage, streams and counters](docs/tracking-node.md). With a project-only install, prefix CLI commands with `npx`.

### Python

Use [PyPI](https://pypi.org/project/reduce-ai-costs/) in a Python 3.9+ virtual environment. The CLI also requires Node.js 18.3+.

```sh
python -m pip install reduce-ai-costs
```

```python
from reduce_ai_costs import track_usage

track_usage(client)  # Your existing OpenAI or Anthropic client
```

The [Python recorder](docs/tracking-python.md) supports synchronous and asynchronous non-streaming calls. Use WSL or an export on Windows.

Run `reduce-ai-costs --usage ai-usage.jsonl` to price the sample. For seven complete days, adding `--days 7` to the **audit** projects to 30 days. Check coverage against provider totals first.

## Verify the pilot

Opt in to recording outcomes and latency on both workers with [Node.js](docs/tracking-node.md#record-a-pilot) (`{ verify: true }`) or [Python](docs/tracking-python.md#record-a-pilot) (`verify=True`). Start fresh logs and run comparable workloads. When each file covers seven complete days, run the following in the directory with `ai-usage-before.jsonl` and `ai-usage-after.jsonl`.

```sh
reduce-ai-costs verify --days 7
```

Verification compares cost per successful request, failures, tokens and latency on matched routes. It reads the whole sample without date filtering or projection. Provide charges for every request, including failures, to compare actual bills. Token-only estimates use catalog prices. Incomplete billing or unpriced failures can prevent a comparison. [Try a worked example offline.](skills/reduce-ai-costs/references/verify.md)

## Catch cost increases in pull requests

The [GitHub Action](docs/monitoring.md#pull-request-workflow) flags higher provider list costs on matched routes. Use `fail-on-increase: 'true'` to fail the check on increases or inconclusive comparisons. Supply trusted usage totals to compare at your own traffic volume.

## Install the skill

```sh
npx skills add cheaper-inference/reduce-ai-costs --skill reduce-ai-costs
```

Select your agent, restart it and ask for a review.

> Compare my bill with Cheaper Inference. Show which files to switch, which to leave alone and how much spend you could verify. Ask before editing code or sending live requests.

## Install in a coding agent

With the CLI installed, use `reduce-ai-costs install --agent codex` or choose `claude`, `cursor`, `openclaw` or `agents`. Use one install method per agent. See [agent setup](docs/agent-install.md) for project and global installs.

[Claude Code marketplace](docs/distribution.md#claude-code-marketplace) · [Cursor](docs/distribution.md#cursor-and-openclaw) · [OpenClaw on ClawHub](https://clawhub.ai/fab-keak/skills/reduce-ai-costs) · [VS Code](https://marketplace.visualstudio.com/items?itemName=cheaper-inference.reduce-ai-costs) · [Local MCP](docs/distribution.md)

## Develop locally

```sh
git clone https://github.com/cheaper-inference/reduce-ai-costs.git
cd reduce-ai-costs
node bin.mjs --demo
npm test
python3 -m unittest discover -s test -p 'test_tracking.py'
```

Use Node.js 24 for the full test suite. There are no runtime package dependencies. If you change the shared price comparison or import logic, rebuild the optional [browser calculator](https://cheaper-inference-reduce-ai-costs.vercel.app/) with `npm run build:web`.

[MIT license](LICENSE)
