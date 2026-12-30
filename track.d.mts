export interface UsageStats {
  /** Records written, including observed failures in verification mode. */
  recorded: number;
  /** Observed results without eligible usage or a direct route. */
  skipped: number;
  /** Eligible requests lost to a write error or full queue. */
  dropped: number;
}

export interface UsageTracker {
  /** Snapshot of counters. Does not wait for outstanding writes. */
  stats(): UsageStats;
  /** Wait for writes already queued, without detaching the client. */
  flush(): Promise<void>;
  /** Detach this recorder and wait for writes already queued. */
  stop(): Promise<void>;
}

interface CreateResource {
  create(...args: never[]): unknown;
}

export type TrackableClient =
  | { chat: { completions: CreateResource } }
  | { responses: CreateResource }
  | { embeddings: CreateResource }
  | { messages: CreateResource };

/**
 * Record token counts for one OpenAI or Anthropic server SDK client.
 * The file defaults to ai-usage.jsonl in the working directory.
 */
export function trackUsage(client: TrackableClient, options?: {
  file?: string;
  /** Include a public, project-relative JS or TS call site to distinguish routes. */
  path?: string;
  /** Record outcomes and latency, including the dedicated Cheaper Inference pilot. */
  verify?: boolean;
}): UsageTracker;
