# Reduce AI Costs

Find the OpenAI and Anthropic calls that would cost less through [Cheaper Inference](https://www.cheaperinference.com). Keep your models and SDKs. See the dollar difference and review a reversible code change before routing any traffic.

## Install the skill

Run this in the project you want to audit, then select your coding agent.

```sh
npx skills add cheaper-inference/reduce-ai-costs --skill reduce-ai-costs
```

For Claude Code 2.1.275 or newer, you can install the plugin directly instead.

```text
/plugin install reduce-ai-costs --marketplace cheaper-inference/reduce-ai-costs
```

Start a new session and ask the agent to review the project.

> Show which model calls cost the most and which could use fewer tokens. Compare the same models on Cheaper Inference. Tell me how much of my bill you could verify. Ask before making changes or sending live requests.

[Claude Code marketplace](docs/distribution.md#claude-code-marketplace) · [Cursor](docs/distribution.md#cursor-and-openclaw) · [OpenClaw on ClawHub](https://clawhub.ai/fab-keak/skills/reduce-ai-costs) · [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=cheaper-inference.reduce-ai-costs) · [GitHub Actions](docs/monitoring.md) · [Python](#python)

## Install and run

Run these commands in your application directory with [Node.js](https://nodejs.org/) 18.3+ and npm. We recommend Node.js 24. The audit is free and requires no account or API key.

```sh
npm install -g https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.3.0
reduce-ai-costs
```

Prefer a one-time check? Run `npx --yes https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.3.0` in your project. Both commands install directly from the [GitHub release](https://github.com/cheaper-inference/reduce-ai-costs/releases/tag/v1.3.0).

The first run finds SDKs and model calls in JavaScript, TypeScript and Python, checks endpoints and features, and looks for a local usage export. It downloads the [public price list](https://api.cheaperinference.com/public/models) once. Source code, prompts, usage and model names stay on your machine. The scanner reads code as text. It never starts your application.

| Your starting point | Next command |
| --- | --- |
| Just the code | `reduce-ai-costs` shows unit rates, potential savings per $1,000 at list prices and places to cut token waste. |
| A model and monthly list spend | `reduce-ai-costs estimate --model gpt-5.4-mini --spend 1000` shows a range for different input and output mixes. |
| A billing export | `reduce-ai-costs --usage usage.csv --html ai-costs.html` creates a local report with a switch for each route. |
| An app with no usage export | [Record actual token counts](#measure-your-own-traffic) with your existing SDK. |
| A coding agent | `reduce-ai-costs install --agent codex` installs the [agent skill](#install-in-a-coding-agent) for this project. |
| A usage log and a codebase | `reduce-ai-costs save --usage ai-usage.jsonl` previews only eligible changes with estimated savings. |

Try `reduce-ai-costs --demo` for a complete offline example. These numbers use [fictional usage and pricing](examples/shop).

> **You could save $3,240/month**
>
> Reported token cost **$10,800/month**  
> Cheaper Inference estimate **$7,560/month**  
> Estimated savings **30%**  
> Compared **$10,800 of $10,800** in reported costs
>
> ✓ Same model ID  
> ✓ Streaming and tool calling listed in the catalog  
> ✓ Keep the OpenAI SDK and change the base URL and key

## Measure your own traffic

If you already have a [billing export](#compare-your-own-bill), skip this step. Otherwise, add the recorder to your server. Add `ai-usage.jsonl` to your app's `.gitignore` and run the app normally in a private, writable directory.

### Node.js and TypeScript

Install the library **in the project** so your application can import it. A global CLI install alone cannot do this.

```sh
npm install https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.3.0
```

```js
import OpenAI from 'openai';
import { trackUsage } from 'reduce-ai-costs';

const client = new OpenAI();
trackUsage(client);
```

Keep your existing client if you already have one. The same line works with a direct Anthropic client. For a project-only install, prefix CLI commands with `npx`. See [Node.js coverage, streams and counters](docs/tracking-node.md).

### Python

Install [Reduce AI Costs from PyPI](https://pypi.org/project/reduce-ai-costs/) in a Python 3.9+ virtual environment. The audit command also requires Node.js 18.3+.

```sh
python -m pip install reduce-ai-costs
```

```python
from openai import OpenAI
from reduce_ai_costs import track_usage

client = OpenAI()
track_usage(client)
```

The [Python recorder](docs/tracking-python.md) supports direct, non-streaming OpenAI and Anthropic calls, synchronous or asynchronous. Use WSL or an export on Windows.

### Read the results

Both recorders store only provider, endpoint, model ID and token counts. They skip custom endpoints and unsupported calls. Your normal API usage still costs money. The recorder makes no extra inference requests.

```sh
reduce-ai-costs --usage ai-usage.jsonl
reduce-ai-costs save --usage ai-usage.jsonl
```

A partial log gives sample costs. If the file contains **exactly seven complete days**, add `--days 7` to project the sample to 30 days. This option scales the entire file. It does not filter dates. Check coverage against provider totals before relying on a projection.

## Test a model before funding an account

If the live catalog flags a trial for a model that could save you money, the audit includes a browser link. Eligible users can approve $1 in benchmark credit for one hour. Three fixed prompts test chat, streaming and tool calls. You see the measured cost and latency without a deposit, card or API key to copy. Ongoing spending requires a separate approval and monthly budget.

The audit never starts inference. The hosted MCP tool `start_free_benchmark` returns a browser approval link when available. Ask your agent to [check availability](https://api.cheaperinference.com/public/agent-benchmark) and [run the trial after approval](skills/reduce-ai-costs/references/next-steps.md#try-the-model-with-benchmark-credits). The local token replay works even when the live trial is unavailable.

## Preview and apply a switch

`save` ranks eligible files by estimated savings and shows the proposed diff. It skips unmatched, ambiguous, unsupported and more expensive routes. It makes no live calls and changes nothing by default.

If you decide to apply one preview, use its exact model ID and the same usage and period options.

```sh
reduce-ai-costs save --usage ai-usage.jsonl --model gpt-5.4-mini --apply
git diff
```

Add `--file src/chat.ts` if multiple files qualify. The original provider stays active. Test the code and check pricing, latency, tools, privacy and quality before enabling a pilot.

1. Set a separate `CHEAPER_INFERENCE_API_KEY` in one test worker's secret manager.
2. Set `CHEAPER_INFERENCE_ENABLED=1` on that worker and restart it. All patched clients in the process use the new route.
3. To roll back, unset `CHEAPER_INFERENCE_ENABLED` and restart.

See [how eligibility works](skills/reduce-ai-costs/references/save.md) and [manual migration and draft PRs](skills/reduce-ai-costs/references/migrate.md). For paid testing, `reduce-ai-costs benchmark --help` explains the [optional synthetic benchmark](skills/reduce-ai-costs/references/benchmark.md). Only `--live` sends inference requests. [Local cost replay](skills/reduce-ai-costs/references/next-steps.md) is free.

## Install in a coding agent

Choose one of `codex`, `claude`, `cursor`, `openclaw` or `agents`. Run from your project or agent workspace.

```sh
reduce-ai-costs install --agent codex
```

Use `--dry-run` to inspect the destination, `--global` for a personal install, or `--update` to refresh an unchanged managed copy. Restart the agent after installing. Use one install method per agent to avoid duplicate skills.

[Agent setup](docs/agent-install.md) · [Skills CLI, Python, uvx and local MCP](docs/distribution.md) · [GitHub Action and budget monitoring](docs/monitoring.md)

## Compare your own bill

Use one project and one period. Keep billing data out of version control. The tool prefers the actual token charge in `current_usd` when present. Otherwise it uses reference list prices. Include discounts in your reported cost. Keep ordinary input, cached reads and cache writes separate.

- [CSV, JSON and JSONL imports](skills/reduce-ai-costs/references/imports.md) cover OpenAI, Anthropic, OpenRouter, Langfuse and OmniRoute. Pass `--usage FILE` if multiple exports are present.
- [Scoped provider reads](skills/reduce-ai-costs/references/connect.md) use `--connect PROVIDER --scope ID --days N`. They require separate credentials for that service.
- [Local SQLite](skills/reduce-ai-costs/references/sqlite.md) uses `--sqlite FILE --table NAME` on Node.js 22.13+.
- [Normalized usage](skills/reduce-ai-costs/references/usage.md) supports per-route attribution. Use `--usage-template` to generate a starting file. Aggregate model totals default to one month.

The report shows the compared share of known spend and excluded requests. Price-only comparisons have no verified code match. Catalog entries cannot establish runtime compatibility. Availability, fallback, caching, context limits, geography and special pricing can change the final bill. Suggested experiments for retries, agent loops, long prompts and batching stay outside the savings estimate.

Use `--scan-only` for an offline inventory, `--catalog FILE` for an offline comparison, `--model-map FILE` for dynamic model IDs and `--no-discover` to skip automatic billing imports. Run `reduce-ai-costs --help` for more options. Local HTML reports include costs and source paths. `--share-html FILE` removes names and code locations but still includes costs.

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
