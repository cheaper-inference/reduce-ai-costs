# Measure a Node.js app without a billing export

Install the package in your application directory. Keep your existing OpenAI or Anthropic SDK.

```sh
npm install https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.4.0
```

Add `ai-usage.jsonl`, `ai-usage-before.jsonl` and `ai-usage-after.jsonl` to your application's `.gitignore`. Keep the log in a trusted, private directory. Add the import and `trackUsage(client)` to the server code where you construct your existing client.

```js
import OpenAI from 'openai';
import { trackUsage } from 'reduce-ai-costs';

const client = new OpenAI();
trackUsage(client);
```

Use the same call with `new Anthropic()`. For CommonJS, use `const { trackUsage } = await import('reduce-ai-costs')` inside an async function. The recorder wraps supported methods on this client instance only. It never sends a request, changes the request parameters or switches providers. Your application's normal API calls still incur their usual charges.

## Read your results

Run the app normally. From its working directory, compare the sample at public prices.

```sh
npx reduce-ai-costs --usage ai-usage.jsonl
```

For a monthly estimate, start a fresh log, record a complete period and specify how many full days it covers. For example, after seven days run the following command.

```sh
npx reduce-ai-costs --usage ai-usage.jsonl --days 7 --html ai-costs.html
```

The CLI compares costs locally with one download of the public price list. The file contains no dates. The `--days` option scales all rows to 30 days without filtering. Check coverage before projecting. If you pay negotiated rates, use a [billing export with actual charges](../skills/reduce-ai-costs/references/usage.md) to verify savings.

## Check coverage

The package ships TypeScript declarations. Keep the handle returned by your initial call to check counts, choose a file or detach the recorder.

```ts
import { trackUsage, type UsageTracker } from 'reduce-ai-costs';

const tracker: UsageTracker = trackUsage(client, { file: 'logs/ai-usage.jsonl' });
// After your normal requests and streams have finished
await tracker.flush();
console.log(tracker.stats());
await tracker.stop();
```

Create the parent directory first. A relative path is fixed when you attach the recorder. Registering the same client twice with the same options returns the same handle. Stop it before changing options. `flush()` waits for queued writes. `stop()` restores the original methods, stops observing new results and waits for queued writes. It does not wait for pending requests.

- `recorded` counts rows successfully appended.
- `skipped` counts observed results with missing, invalid or unsupported usage, including custom routes. Calls that never produce a parsed result may be absent from every counter.
- `dropped` counts eligible records lost to write failures or a full queue. Check the directory and permissions. An unavailable log leaves SDK responses intact.

## Record a pilot

To compare an approved pilot with the original route, replace the initial recorder call on each worker with the following line. Keep the client's existing routing configuration.

```js
const tracker = trackUsage(client, { verify: true, path: 'src/chat.ts' });
```

The optional `path` labels every request from this client, even outside verification. Use the same public, project-relative JS or TS filename on both workers. Omit it if the client serves multiple files. The separate `file` option sets the output location.

Verification adds `success` and `latency_ms` and records observed failures. It defaults to `ai-usage-before.jsonl` for the direct provider and `ai-usage-after.jsonl` for the Cheaper Inference client. Use fresh logs. After requests and streams finish, call `await tracker.flush()` and check `tracker.stats()` on each worker. Stream timings include the time your application spends consuming events.

Run `npx reduce-ai-costs verify` from the directory containing both logs. See [how to compare costs, latency and failures](../skills/reduce-ai-costs/references/verify.md).

## What gets recorded

- OpenAI Chat Completions, Responses and Embeddings, and Anthropic Messages through the instance's `create` methods. The default mode accepts direct SDK endpoints. Verification also recognizes Cheaper Inference at `https://api.cheaperinference.com/v1` for OpenAI and `https://api.cheaperinference.com` for Anthropic. Other custom base URLs are skipped. The recorder cannot detect transparent proxies or custom transports.
- Successful streams consumed with `for await` on `create({ stream: true, ... })` are counted only when the SDK supplies final token usage. Chat Completions typically requires `stream_options: { include_usage: true }`. The recorder never adds this option. Interrupted streams, raw HTTP bodies, separate stream helpers and calls through previously bound methods can go unobserved.
- By default, each line stores the provider, endpoint, model ID and disjoint token counts. Missing cache-read counts remain unknown. The recorder excludes prompts, answers, headers, keys and request IDs. Use public model IDs. Model names and volume can still be sensitive.

```json
{"provider":"openai","endpoint":"chat","model":"gpt-5.4-mini","usage":{"input":100,"output":7,"cache_read":20,"cache_write":0}}
```

Use a local `.jsonl` or `.ndjson` file with a single writer. New files are owner-only on POSIX. Symlinks, hard links, nonregular files and POSIX files accessible by others are rejected. Writes are queued asynchronously, up to 1,024 per recorder. Rotate logs before 200,000 records or 64 MiB. If storage is ephemeral, read-only or shared across workers, use a provider export instead.
