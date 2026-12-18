# Use Reduce AI Costs with your own tools

All entry points use the same local Node.js scanner. Install Node.js 18.3 or newer on the machine or container running the audit. Use a maintained Node LTS release when possible. The audit needs no Cheaper Inference key.

## Install a pinned release

The CLI and skill are packaged with each [GitHub release](https://github.com/cheaper-inference/reduce-ai-costs/releases/tag/v1.3.0). Use one command for a one-off audit or install for repeat use. Both use the tagged GitHub archive directly. Neither requires Git or a registry login.

```sh
npx --yes https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.3.0 --demo
```

```sh
npm install -g https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.3.0
reduce-ai-costs --version
reduce-ai-costs --demo
```

For a local npm archive, run `npm install -g ./reduce-ai-costs-1.3.0.tgz`. For a local wheel use `python -m pip install ./reduce_ai_costs-1.3.0-py3-none-any.whl` inside a virtual environment. Verify downloaded files against the release checksums. Run `npm uninstall -g reduce-ai-costs` or `python -m pip uninstall reduce-ai-costs` to remove the respective package. Any project files or agent installations you created remain in place.

To import the recorder into an application, see [Node.js setup](tracking-node.md) or [Python setup](tracking-python.md).

## Coding agents

With the installed CLI, run `reduce-ai-costs install --agent codex` from your project. See [all supported agents and install options](agent-install.md). Alternatively, install only the skill with the [Skills CLI](https://skills.sh/docs/cli).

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

## Claude Code marketplace

Add the Cheaper Inference marketplace from GitHub and install the plugin in Claude Code.

```sh
claude plugin marketplace add cheaper-inference/reduce-ai-costs
claude plugin install reduce-ai-costs@cheaper-inference-costs
```

Start a fresh session and run `/reduce-ai-costs:reduce-ai-costs`. The plugin supplies the skill and its local helpers. It configures no hooks or MCP servers. To remove it, run `claude plugin uninstall reduce-ai-costs@cheaper-inference-costs`.

## Cursor and OpenClaw

[Reduce AI Costs on ClawHub](https://clawhub.ai/fab-keak/skills/reduce-ai-costs) is published by `@fab-keak`. Read the [security report](https://clawhub.ai/fab-keak/skills/reduce-ai-costs/security-audit) before installing. Version 1.0.0 was flagged for review because the scanner inspected only part of the package and found undeclared tool access. The ClawHub copy uses MIT-0. The GitHub source uses MIT.

```sh
openclaw skills install @fab-keak/reduce-ai-costs
```

The scanner runs Node.js and reads project files. Use `--scan-only` for an offline inventory. The default comparison fetches the public price list. Provider reports and live benchmarks can use credentials and network access. Live tests can incur charges. Approve code changes and draft pull requests separately. The optional pull request command runs Git and `gh` with the current environment. Provide only the credentials needed for the task.

If you already have the Reduce AI Costs CLI, choose the matching command in your project or OpenClaw workspace. Use one installation method per agent.

```sh
reduce-ai-costs install --agent cursor
```

```sh
reduce-ai-costs install --agent openclaw
```

In Cursor, start a new chat and select `/reduce-ai-costs`. In OpenClaw, start a new session and ask for a Reduce AI Costs audit. To keep everything local, specify `--scan-only`. These installs work directly from the CLI without a directory listing. Cursor plugin maintainers can also load the [plugin manifest](../.cursor-plugin/plugin.json) from the repository root.

## VS Code

Install [Reduce AI Costs from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=cheaper-inference.reduce-ai-costs) in VS Code 1.100 or newer. You can also install it from a terminal with the VS Code CLI.

```sh
code --install-extension cheaper-inference.reduce-ai-costs
```

For a manual install, download the `.vsix` from the [release](https://github.com/cheaper-inference/reduce-ai-costs/releases/tag/v1.3.0) and verify it against `SHA256SUMS`. Choose **Extensions: Install from VSIX...** in the Command Palette. Open a trusted local project, then run **Reduce AI Costs: Audit Workspace Offline**. No separate Node installation is required for this command. The bundled chat skill requires Node.js for its scripts. See [extension commands and privacy](../editors/vscode/README.md).

## Python and uvx

Install [Reduce AI Costs from PyPI](https://pypi.org/project/reduce-ai-costs/) in a Python 3.9+ virtual environment. The audit command uses the bundled scanner and requires Node.js 18.3+ on PATH. Try the offline demo first.

```sh
python -m pip install reduce-ai-costs
reduce-ai-costs --demo
```

To run a scan or analyze a usage export with [uv](https://docs.astral.sh/uv/guides/tools/), run either command in your project.

```sh
uvx reduce-ai-costs --root . --scan-only
uvx reduce-ai-costs --usage ./ai-usage.json
```

To pin this release, use `python -m pip install reduce-ai-costs==1.3.0`. To build a wheel and source archive from a checkout, run `python -m build` with the Python `build` package installed.

## Find a trial after an audit

With the current source version, online `analyze_ai_costs` results can include a `benchmark` suggestion for a lower-cost chat model. The read-only MCP server cannot spend or grant access. [Check current availability](https://api.cheaperinference.com/public/agent-benchmark) before offering the trial. For eligible users, the [local agent tools](../skills/reduce-ai-costs/references/next-steps.md#try-the-model-with-benchmark-credits) handle approval and report measured costs. An audit alone never authorizes a live request.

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
