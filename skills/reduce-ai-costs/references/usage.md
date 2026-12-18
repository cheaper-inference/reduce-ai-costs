# Usage and pricing

Pass an aggregate JSON object to `--usage`. One row per distinct model ID as used by the application. Use whole token counts, including zero for an unused output bucket. Omit `days` for a full month. Otherwise, the helper multiplies each amount by 30 divided by the number of observed days. Use a representative period.

```json
{
  "days": 7,
  "models": [
    {
      "model": "gpt-5.4-mini",
      "input": 12000000,
      "output": 2500000,
      "cache_read": 8000000,
      "cache_write": 0,
      "current_usd": 20.85
    }
  ]
}
```

- `input` counts ordinary uncached input only. `cache_read` and `cache_write` are separate and optional. When a provider includes cached tokens in total input, subtract them first. If a provider reports ordinary input and cache buckets separately, keep each as supplied.
- `output` includes billed reasoning tokens once. Keep charges for tools, storage, images and other non-token services outside both sides.
- `current_usd` is the actual cost of those tokens during the same period. If absent, the helper uses the catalog's reference list rates. Avoid using list as an actual bill for resellers, batch traffic, commitments or custom contracts.
- If only a monthly request count and representative average token counts are known, multiply each bucket by that count. Label this a projection and state the assumptions. An invoice total alone cannot reconstruct a token mix.
- Combine repeated calls under the same ID once. Reconcile provider-specific IDs and aliases manually when billing exports use a different spelling. Never substitute a different model or assign unattributed spend across models arbitrarily.

## How to check a figure

For each bucket, multiply tokens by the corresponding USD per million rate and divide by 1,000,000. Sum without rounding. Compare the resulting cost with `current_usd`, or apply the same calculation using `reference_*` rates. Subtract the proposed cost from the baseline. Divide the total difference by the total compared baseline for the percentage. A zero baseline has no percentage. A missing required price is unknown.

The helper uses the catalog's advertised base input, output and cache rates. It assumes standard routing, ordinary context, the same token and cache mix and no special account terms. Discounts and availability can change. Check context tiers per request, service tiers, cache TTL, routing modes, region, zero data retention and fallback terms before relying on a quote. Separate exceptional traffic from the comparison when a base rate does not apply. Never apply `discount_percent` again.

For manual comparisons use the same rules. Match `id` or an unambiguous listed alias, check `supported_endpoints`, `supports_streaming`, `supports_vision`, `supports_reasoning` and `features` (including `tool-use` and `structured-output`). Missing flags mean unverified. A Gemini native call needs its own protocol check even if the model appears in the OpenAI-compatible catalog.

A local catalog snapshot must have the same `{"models":[...]}` shape as the public endpoint. An audit with unavailable pricing exits with status 2 and retains the inventory. Invalid arguments or usage inputs exit with status 1.
