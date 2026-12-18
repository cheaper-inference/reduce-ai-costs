# Reduce AI Costs

Find out how much you could save by routing the models you already use through [Cheaper Inference](https://www.cheaperinference.com). Run the audit from your terminal or install it as a coding agent skill. No Cheaper Inference account, API key or deposit required.

## Try it in 30 seconds

Run this in your application's root folder with Node.js 18.3 or newer and Git installed.

```sh
npx github:cheaper-inference/reduce-ai-costs
```

The audit finds model calls, shows the files and lines, and compares rates for the same models using the [live public catalog](https://api.cheaperinference.com/public/models). Your code stays on your machine. The scanner never runs the application, changes credentials or switches traffic.

To see a complete report with illustrative data, run the demo. Once downloaded, the demo works offline.

```sh
npx github:cheaper-inference/reduce-ai-costs --demo
```

> **You could save $3,240/month**
>
> Reported monthly spend **$10,800**\
> Cheaper Inference estimate **$7,560**\
> Estimated savings **30%**
>
> ✓ Same model ID\
> ✓ Streaming and tool calling listed in the catalog\
> ✓ Keep the OpenAI SDK and update its base URL and key

The [demo](examples/shop) uses fictional usage and rates. Your savings depend on actual traffic and contract terms.

## Get your monthly estimate

Use the model IDs found in your code. Put one row per model in a local file such as `usage.json`. Keep billing data out of source control.

```json
{
  "models": [
    {
      "model": "gpt-5.4-mini",
      "input": 12000000,
      "output": 2500000,
      "cache_read": 8000000,
      "current_usd": 20.85
    }
  ]
}
```

```sh
npx github:cheaper-inference/reduce-ai-costs --usage usage.json
```

Use monthly totals. For a shorter sample, add `"days": 7` at the top level to project seven days to 30. Count each token once. Exclude cache reads and writes from ordinary input. Include the actual token charge in `current_usd` when available. Otherwise the comparison uses reference list prices.

The report counts price increases as well as savings. If only some models benefit, it shows the effect of switching just those. Unverified routes stay out of the headline figure. Without usage, you get a model inventory and unit rates. See [pricing assumptions](skills/reduce-ai-costs/references/usage.md).

## Use with a coding agent

```sh
npx skills add cheaper-inference/reduce-ai-costs --skill reduce-ai-costs
```

Then ask your agent in the application project.

> Use Reduce AI Costs to check my models, compare my bill with Cheaper Inference and tell me which calls are worth switching. Ask before sending source files, running paid tests or editing code.

The [skill](skills/reduce-ai-costs/SKILL.md) works independently of the [Cheaper Inference MCP server](https://github.com/cheaper-inference/cheaper-inference-plugin). An optional MCP review sends only the complete files you approve for remote analysis.

## Run from a checkout

If your package manager restricts Git sources, clone the repo or download its ZIP. No dependency installation is needed.

```sh
git clone https://github.com/cheaper-inference/reduce-ai-costs.git reduce-ai-costs
cd reduce-ai-costs
node bin.mjs --demo
node bin.mjs --root /path/to/your/app
npm test
```

| Option | Purpose |
| --- | --- |
| `--root DIR` | Audit a different directory. Defaults to the working directory. |
| `--usage FILE` | Read aggregate counts or a token-only request sample. Use `-` for stdin. |
| `--json` | Print a machine-readable report. |
| `--scan-only` | Scan code without fetching prices. |
| `--catalog FILE` | Compare against a local public catalog snapshot. |
| `--demo` | Try the bundled example. Can be combined with `--json`. |

## What gets checked

The scanner recognizes common JavaScript, TypeScript and Python patterns for OpenAI, Anthropic, Gemini, the Vercel AI SDK and direct HTTP. It skips tests, dependencies, generated files, hidden directories and symlinks. Runtime model IDs, wrappers, custom gateways and native API variants may need manual review.

The default CLI makes one anonymous GET request for the whole model catalog. It doesn’t send your files, usage, prompts or model list. It compares public base rates, including cache rates where supplied. Long contexts, special service tiers, regions, retention settings and changing capacity can affect billed prices. Catalog checks cannot prove runtime compatibility.

## Benchmark or switch

[Replay token counts locally](skills/reduce-ai-costs/references/next-steps.md) for a free cost benchmark. To check latency and output quality, use an approved live test with a spending cap. You can [request benchmark credits](https://www.cheaperinference.com/book-demo?interest=models) before sending live traffic.

For a compatible OpenAI application, point a separate client at `https://api.cheaperinference.com/v1`. For Anthropic, use `https://api.cheaperinference.com`. Set a dedicated `CHEAPER_INFERENCE_API_KEY` with your secret manager. Keep your current provider key on its original host. Test the same model, streaming and tool calls before switching traffic. See the [integration guides](https://www.cheaperinference.com/docs/integrations).

## License

[MIT](LICENSE)
