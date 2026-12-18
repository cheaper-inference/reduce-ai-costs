# Use Reduce AI Costs with your own tools

All entry points use the same local Node.js scanner. Install Node.js 18.3 or newer on the machine or container running the audit. Use a maintained Node LTS release when possible. The audit needs no Cheaper Inference key.

## Install a pinned release

Use the [release downloads](https://github.com/cheaper-inference/reduce-ai-costs/releases/tag/v1.1.0) for the single-file calculator, agent ZIP, npm archive, Python wheel, Python source archive and SHA-256 checksums. The downloads use a fixed commit in the same public repository. The calculator can run from disk. Save the raw page with the `.html` extension. Check the sums of the packages you download against `SHA256SUMS`.

With Node.js on PATH, choose the installed-package command for your tool.

```sh
npx --offline --yes ./reduce-ai-costs-1.1.0.tgz --demo
uvx --from ./reduce_ai_costs-1.1.0-py3-none-any.whl reduce-ai-costs --demo
```

For Git installs without a separate registry, pin the release tag.

```sh
npx github:cheaper-inference/reduce-ai-costs#v1.1.0 --demo
uvx --from git+https://github.com/cheaper-inference/reduce-ai-costs.git@v1.1.0 reduce-ai-costs --demo
```

## Coding agents

From the application directory, install only the skill with the [Skills CLI](https://skills.sh/docs/cli).

```sh
npx skills add cheaper-inference/reduce-ai-costs --skill reduce-ai-costs
```

Select your agent when prompted. For a manual install, copy the entire [reduce-ai-costs](../skills/reduce-ai-costs) directory into one of these locations. Keep its scripts and references alongside SKILL.md.

| Agent | Destination in the project or workspace |
| --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `.agents/skills/reduce-ai-costs/` |
| [Claude Code](https://code.claude.com/docs/en/skills) | `.claude/skills/reduce-ai-costs/` |
| [Cursor](https://cursor.com/docs/context/skills) | `.cursor/skills/reduce-ai-costs/` |
| [OpenClaw](https://docs.openclaw.ai/tools/skills) | `skills/reduce-ai-costs/` in the agent workspace |

Start a new session in the project and ask the agent to review your application.

> Use Reduce AI Costs to audit this app. Which models are worth moving to Cheaper Inference? Check streaming and tool use. Leave my code unchanged.

The agent needs access to local files and a terminal. For remote workspaces, add the skill and Node to the remote environment. To keep the audit offline, ask for a scan only or supply a public pricing snapshot. The agent's own model and data policies still apply.

## Python and uvx

Use Python 3.9+, Git and [uv](https://docs.astral.sh/uv/guides/tools/). The Python wrapper forwards arguments to the bundled Node CLI. Put `node` on PATH first.

```sh
uvx --from git+https://github.com/cheaper-inference/reduce-ai-costs.git reduce-ai-costs --demo
uvx --from git+https://github.com/cheaper-inference/reduce-ai-costs.git reduce-ai-costs --root . --scan-only
```

Alternatively, install from GitHub in an active Python virtual environment.

```sh
python -m pip install git+https://github.com/cheaper-inference/reduce-ai-costs.git
reduce-ai-costs --usage ./ai-usage.json
```

For reproducibility, append `@<commit-sha>` to the Git URL. To build a wheel and source archive from a checkout, run `python -m build` with the Python `build` package installed. GitHub installation works independently of a PyPI release.

## Local MCP server

Use a trusted checkout and configure your MCP client to launch `node` with absolute paths. For example, a client with a JSON server configuration can start in offline mode.

```json
{
  "mcpServers": {
    "reduce-ai-costs": {
      "command": "node",
      "args": ["/absolute/path/to/reduce-ai-costs/mcp.mjs", "--root", "/absolute/path/to/app", "--scan-only"]
    }
  }
}
```

The only tool is `analyze_ai_costs`. It takes an empty object `{}`. The operator chooses the app and data files at launch. To change coverage, edit the configuration and restart the server.

| Launch options after `--root DIR` | Behavior |
| --- | --- |
| `--scan-only` | Offline inventory of model IDs, SDKs and detected features |
| No additional options | Retrieve public rates without sending code, model IDs or usage |
| `--usage /path/to/usage.json` | Compare the supplied [token counts](../skills/reduce-ai-costs/references/usage.md) with live rates |
| `--catalog /path/to/catalog.json` | Use a local snapshot, optionally with `--usage`, for an offline comparison |

The server does not discover billing files automatically. Choose an individual trusted application directory and regular files up to 16 MiB each. The scanner skips symlinks. Tool responses include model IDs, SDKs, capability checks and cost estimates where available. Source code, local paths, prompts and raw errors are omitted. Only share these summaries with a trusted MCP client.

Each call has a 35-second deadline and a 4 MiB intermediate report limit. The final summary covers up to 25 models and three calls per model or 50 calls in scan-only mode. Check `truncated` and `warningCount`. Use the local CLI for complete results and file locations.
