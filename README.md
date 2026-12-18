# Reduce AI Costs

Find out which model calls are worth moving to [Cheaper Inference](https://www.cheaperinference.com), how much you could save and where your app might be wasting tokens. Run the audit locally without creating an account, entering an API key or changing your application.

**[Browser calculator](https://cheaper-inference-reduce-ai-costs.vercel.app/)** · [Downloads](https://github.com/cheaper-inference/reduce-ai-costs/releases/tag/v1.1.0) · [Agent setup](docs/distribution.md) · [Supported exports](skills/reduce-ai-costs/references/imports.md) · [Benchmark](skills/reduce-ai-costs/references/benchmark.md) · [Migration](skills/reduce-ai-costs/references/migrate.md) · [GitHub Action](docs/monitoring.md)

## Try it in 30 seconds

Run this in your application directory with Node.js 18.3+ and Git installed.

```sh
npx github:cheaper-inference/reduce-ai-costs
```

The scanner finds common JavaScript, TypeScript and Python calls, SDKs, endpoints and required features. It looks for a local usage export and fetches the [full public price list](https://api.cheaperinference.com/public/models) in one anonymous request. Your code, prompts, usage and model list stay local. The scanner reads source as text and never runs the application.

To try the complete report with [illustrative usage and rates](examples/shop), run the offline demo.

```sh
npx github:cheaper-inference/reduce-ai-costs --demo --html ai-costs-demo.html
```

> **You could save $3,240/month or $38,880/year**
>
> Reported monthly spend **$10,800**  
> Cheaper Inference estimate **$7,560**  
> Estimated savings **30%**  
> Compared **$10,800 of $10,800** in reported costs
>
> ✓ Same model ID  
> ✓ Streaming and tool calling listed in the catalog  
> ✓ Keep the OpenAI SDK and change its base URL and key

Open the HTML file to switch individual routes in the estimate, keep cheaper existing providers, change usage volume or save a PDF. The demo figures are fictional. If you prefer the browser without a terminal, [download the single HTML file](https://github.com/cheaper-inference/reduce-ai-costs/raw/refs/heads/main/docs/index.html) and open it locally. Enter totals or choose an export. The calculator can use live rates or a saved catalog. It checks prices only. Use the CLI to verify code compatibility.

## Compare your own bill

Start with one project and one period. Keep billing exports out of version control.

| What you have | What to do |
| --- | --- |
| Code only | Run the audit for unit prices, compatibility and code findings. Add `--usage-template` to print a JSON template for detected models. |
| OpenAI, Anthropic, OpenRouter, Langfuse or OmniRoute exports | Pass `--usage FILE` with [CSV, JSON or JSONL](skills/reduce-ai-costs/references/imports.md). If multiple files are found, choose one. |
| A provider account | Use [scoped usage reads](skills/reduce-ai-costs/references/connect.md) for an OpenAI project, Anthropic workspace, OpenRouter workspace or one Langfuse Cloud model. Credentials go only to that service. |
| OmniRoute or a local application database | Use [read-only SQLite](skills/reduce-ai-costs/references/sqlite.md) with Node.js 22.13+ and a snapshot containing one row per request. |
| A token-only sample | [Replay it locally](skills/reduce-ai-costs/references/next-steps.md). No inference requests or charges. |
| A negotiated contract | Include the actual USD token charge in `current_usd`. Otherwise the comparison uses reference list rates. |

```sh
npx github:cheaper-inference/reduce-ai-costs --usage openai-usage.csv --days 7 --html ai-costs.html
npx github:cheaper-inference/reduce-ai-costs --sqlite ./omniroute.db --table call_logs --days 30
npx github:cheaper-inference/reduce-ai-costs --connect openai --scope proj_example --days 30
```

For normalized JSON, use one row per model or disjoint route. Here is a monthly example.

```json
{
  "models": [
    {"model":"gpt-5.4-mini","input":12000000,"output":2500000,"cache_read":8000000,"current_usd":20.85}
  ]
}
```

Count cached reads and writes separately from ordinary input. Aggregate totals default to one month. Request logs with no period show sample costs only. For a complete shorter period, `--days 7` projects seven days to 30. It does not filter dates. See [usage and pricing assumptions](skills/reduce-ai-costs/references/usage.md).

### Read the result

- **Which calls should move?** The report compares exact IDs or unique catalog aliases. It includes price increases in the net figure and shows the potential benefit of switching only cheaper routes. With billing data alone, the report labels rows **Price only**.
- **How much was checked?** Look for compared requests, known baseline spend and exclusions. If 99 requests fit the model and one is too long, only the outlier is excluded. Supply endpoint or source locations to separate multiple uses of the same model. Unsupported or ambiguous routes need review.
- **Where could you cut waste?** The report highlights evidence of repeated calls, extra retries, agent loops, missed caching opportunities, long histories, independent work suitable for batching, high output limits and tasks worth testing on smaller models. It gives a location or observation and a suggested experiment. These potential savings stay out of the headline figure until measured.
- **What could change the estimate?** Rates, availability, fallback routing, context tiers, cache hits, regions and contract terms can affect the bill. Catalog checks cannot establish runtime quality, latency or data handling.

### Useful flags

| Option | Purpose |
| --- | --- |
| `--root DIR` | Scan a different project. Defaults to the working directory. |
| `--model-map FILE` | Resolve dynamic IDs with a JSON object such as `{"LLM_MODEL":"gpt-5.4-mini"}` or a relative file and line. The scanner never evaluates app code or reads dotenv secrets. |
| `--no-discover` | Skip automatic local export discovery. |
| `--scan-only` | Offline inventory and code findings without billing imports or pricing. |
| `--catalog FILE` | Use a local copy of the public catalog. |
| `--json` | Print a machine-readable report. |
| `--html FILE` | Write a new interactive report with code locations. |
| `--share-html FILE` | Hide model names, code paths, rate cards and diagnostics. Costs remain visible. Review before sharing. |

## Test a switch without changing production

```sh
npx github:cheaper-inference/reduce-ai-costs benchmark --provider openai --model gpt-5.4-mini --tools --runs 3 --max-usd 0.25
npx github:cheaper-inference/reduce-ai-costs migrate --model gpt-5.4-mini
```

The first command checks prices and the proposed test budget. Only `--live` starts billable inference. The [benchmark](skills/reduce-ai-costs/references/benchmark.md) compares synthetic streaming requests, answer or tool accuracy, time to first token, latency, throughput and cost. It distinguishes estimates from billed receipts. Use provider spending limits for a hard cap. You can [request benchmark credits](https://www.cheaperinference.com/free) before testing.

The second command previews a [reversible migration](skills/reduce-ai-costs/references/migrate.md) for supported direct OpenAI and Anthropic clients. Review the diff before adding `--apply`. Publishing a draft PR requires `--apply --pr` and an authenticated GitHub CLI. The original route stays active by default. Enable one worker with a separate key and `CHEAPER_INFERENCE_ENABLED=1`. Unset the flag and restart to roll back.

## Use with your existing tools

```sh
npx skills add cheaper-inference/reduce-ai-costs --skill reduce-ai-costs
uvx --from git+https://github.com/cheaper-inference/reduce-ai-costs.git reduce-ai-costs --demo
```

The Python wrapper also requires Node.js. See [installation and MCP configuration](docs/distribution.md) for Codex, Claude Code, Cursor, OpenClaw, Python and the local read-only `analyze_ai_costs` tool. Try this request in your agent.

> Audit this app with Reduce AI Costs. Show which calls are worth moving, how much of my bill was covered and the first code change to test. Ask before sending data, running paid tests or changing files.

For ongoing checks, [add the GitHub Action](docs/monitoring.md) to review model changes on pull requests or schedule a weekly budget review. It supports read-only summaries and optional comments for trusted internal PRs.

## Develop locally

```sh
git clone https://github.com/cheaper-inference/reduce-ai-costs.git
cd reduce-ai-costs
node bin.mjs --demo
node bin.mjs --root /path/to/your/app
npm run build:web
npm test
```

Use Node.js 24 for the full test suite, including SQLite. No npm dependencies are required. The calculator is generated from the same comparison and import code as the CLI. Rebuild it after changing either.

[MIT license](LICENSE)
