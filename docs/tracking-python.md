# Measure a Python app without a billing export

Install [Reduce AI Costs from PyPI](https://pypi.org/project/reduce-ai-costs/) in your application's Python 3.9+ virtual environment. The recorder uses only the Python standard library. The audit command also needs Node.js 18.3+ on PATH.

```sh
python -m pip install reduce-ai-costs
```

Add `ai-usage.jsonl` to your application's `.gitignore`. Keep the log in a private, writable directory. Add the import and call below to an existing client before you make requests.

```python
from openai import OpenAI
from reduce_ai_costs import track_usage

client = OpenAI()
track_usage(client)
```

Use the same `track_usage(client)` line with `AsyncOpenAI`, `Anthropic` or `AsyncAnthropic`. The recorder makes no inference requests, changes no request settings and never changes providers. Ordinary requests your application makes still incur their usual charges. It wraps only the given instance's supported `create` methods. Apply it separately to each client you want to measure.

## Check the result

Use your application normally. From the directory where it started, run the audit.

```sh
reduce-ai-costs --usage ai-usage.jsonl
```

This compares the recorded sample against the public price list without uploading it. The sample contains token counts, so the baseline uses list prices. Use [an export with actual charges](../skills/reduce-ai-costs/references/usage.md) if you have a negotiated rate.

To estimate a monthly cost from seven **complete** days, start with an empty log, capture the full period, and run the following command.

```sh
reduce-ai-costs --usage ai-usage.jsonl --days 7 --html ai-costs.html
```

The file contains no dates. The `--days` option scales all recorded usage to 30 days. It cannot filter records or account for missing traffic. Rotate the file before it reaches 200,000 records or 64 MiB.

## Manage the recorder

For a custom path and counters, keep the handle returned by your initial call.

```python
tracker = track_usage(client, file="logs/ai-usage.jsonl")
# Run your existing workload.
print(tracker.stats())
tracker.stop()
```

Create the parent directory first. The recorder fixes the path when attached. Registering the same instance twice reuses the first handle. To change the path, stop that handle before registering again. `stop()` restores the original methods. Calls already in progress can still finish recording.

- `recorded` counts successfully appended rows.
- `skipped` counts returned calls without eligible, complete usage, including streams.
- `dropped` counts records that could not be written. Check the path, file ownership and permissions. Write failures leave application responses intact.

## Coverage and privacy

- Records ordinary non-streaming OpenAI Chat Completions, Responses and Embeddings, plus Anthropic Messages. Only direct default provider URLs are eligible. Custom gateways and already-switched Cheaper Inference clients are skipped.
- Each line contains the requested model, provider, endpoint and four disjoint counts for ordinary input, output, cache reads and cache writes. The recorder excludes prompts, completions, keys, user identifiers and request IDs. The application should use public model IDs. Model names and volumes can still be sensitive.
- The recorder skips streams, unsupported pricing signals, invalid usage and incomplete responses. SDK errors pass through unchanged without a record. Calls made through other methods, pre-existing bound method references or SDKs that prevent wrapping may go unobserved. Check the counters and compare the captured volume with your provider's usage before projecting a monthly bill.
- Use a local POSIX filesystem with secure directory-relative opens and symlink protection. New files are owner-only. Shared, linked or non-regular destinations are rejected. On platforms without these protections, including native Windows, use a billing export or run the app and recorder in WSL.
