# Verify a pilot against the original provider

`reduce-ai-costs verify` compares two local request logs. It reports token counts, charges, cost per successful request, failures and latency. It never sends inference requests, changes routing or uploads a log.

## Try a fictional bill offline

With the CLI on your PATH, run this example in a POSIX shell. It writes two tiny files in a new temporary directory. All charges are fictional.

```sh
(
set -e
demo=$(mktemp -d)
cat > "$demo/control.jsonl" <<'JSONL'
{"provider":"openai","model":"demo-chat","endpoint":"chat","input":1000,"output":100,"success":true,"latency_ms":320,"current_usd":0.010}
{"provider":"openai","model":"demo-chat","endpoint":"chat","input":1000,"output":100,"success":true,"latency_ms":410,"current_usd":0.010}
JSONL
cat > "$demo/pilot.jsonl" <<'JSONL'
{"provider":"cheaper-inference","model":"demo-chat","endpoint":"chat","input":1000,"output":100,"success":true,"latency_ms":300,"current_usd":0.007}
{"provider":"cheaper-inference","model":"demo-chat","endpoint":"chat","input":1000,"output":0,"success":false,"latency_ms":800,"current_usd":0.004}
JSONL
reduce-ai-costs verify --before "$demo/control.jsonl" --after "$demo/pilot.jsonl"
)
```

Total charges fall from $0.020 to $0.011. One pilot request failed, so **cost per success rises from $0.010 to $0.011**. Investigate the failure before expanding the pilot. Two requests per side are enough to show the arithmetic. Use a representative workload for a decision.

## Measure your own app

1. Enable verification in the [Node.js](https://github.com/cheaper-inference/reduce-ai-costs/blob/main/docs/tracking-node.md#record-a-pilot) or [Python](https://github.com/cheaper-inference/reduce-ai-costs/blob/main/docs/tracking-python.md#record-a-pilot) recorder. Run comparable workloads on the original client and a separately approved Cheaper Inference pilot. Normal app traffic can incur charges.
2. Start fresh logs for each period. Keep them private and out of version control. Check recorded, skipped and dropped counts against provider totals. Missing requests can bias the comparison.
3. Run the command in the directory containing `ai-usage-before.jsonl` and `ai-usage-after.jsonl`. Use `--before FILE` and `--after FILE` for other locations.

```sh
reduce-ai-costs verify
```

With a standalone skill, run `node "<skill-dir>/scripts/audit.mjs" verify`. Add `--json` for machine-readable results. Use `--days 7` only when **each** file covers seven complete days. Verification reads every row and leaves costs at the recorded volume. It never filters dates or projects monthly spend.

## Read the comparison

- Each route needs the same model ID, endpoint and optional project-relative `path` on both sides. Use `openai` with `chat`, `responses` or `embeddings`, or `anthropic` with `messages`, for the control. The pilot provider must be `cheaper-inference`. Use one record per request.
- For reported costs, supply the actual token charge in `current_usd` for every request on both sides of a route, including failures. Only enter zero for a confirmed zero charge. The recorders do not collect bills.
- When neither side includes charges, verification can estimate costs from a single public catalog download. Use `--catalog FILE` for an offline snapshot. It withholds comparisons for partial billing, unpriced failures, unsupported usage, missing rates or unmatched routes. Exit status 2 indicates incomplete pricing.
- Cost per success divides total charges, including billed failures, by successful requests. It requires known outcomes and at least one success. Check failure rates and the sample size behind median and p95 latency. Latency excludes known failures. A successful API call can still produce a poor answer. Check task quality, token mix and retries before expanding traffic.
