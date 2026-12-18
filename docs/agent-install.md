# Install Reduce AI Costs in a coding agent

From your project, use the Skills CLI and select the agent you use.

```sh
npx skills add cheaper-inference/reduce-ai-costs --skill reduce-ai-costs
```

You can also use the [Claude Code marketplace](distribution.md#claude-code-marketplace), [ClawHub](distribution.md#cursor-and-openclaw) or [VS Code Marketplace](distribution.md#vs-code). Use one method per agent.

## Install from a pinned release

Open the project you want to audit. Run this command with Node.js 18.3+ and npm, replacing `codex` with your agent from the table.

```sh
npx --yes https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v1.3.0 install --agent codex
```

If you already [installed the CLI](../README.md#install-and-run), use `reduce-ai-costs install --agent codex` instead. The installer copies the skill, its scripts and its references. It does not configure an account, install an SDK into your application or change your routing.

| Agent | `--agent` | Project destination | `--global` destination |
| --- | --- | --- | --- |
| Codex | `codex` | `.agents/skills/reduce-ai-costs` | `~/.agents/skills/reduce-ai-costs` |
| Claude Code | `claude` | `.claude/skills/reduce-ai-costs` | `~/.claude/skills/reduce-ai-costs` |
| Cursor | `cursor` | `.cursor/skills/reduce-ai-costs` | `~/.cursor/skills/reduce-ai-costs` |
| OpenClaw | `openclaw` | `skills/reduce-ai-costs` in the workspace | `~/.openclaw/skills/reduce-ai-costs` |
| Other agents supporting `.agents` | `agents` | `.agents/skills/reduce-ai-costs` | `~/.agents/skills/reduce-ai-costs` |

## Check the install

Start a new session in the project and ask your agent to run the skill.

> Use Reduce AI Costs to audit this app. Show actual costs where possible and label estimates. Check tool calling and streaming before suggesting a switch. Leave the code unchanged.

For an offline check of a local Codex installation, run the following from the project root.

```sh
node .agents/skills/reduce-ai-costs/scripts/audit.mjs --root . --scan-only
```

The normal audit downloads the public price list. It does not send files or usage to Cheaper Inference. The agent itself may send files or output to its own model provider according to your agent settings. To limit access, run the CLI yourself and share a reviewed summary.

## Update or remove

- Use `--dry-run` to preview the destination. Use `--root DIR` for another existing project or `--global` for your home directory.
- Update the CLI, then run the install command with `--update` at the original destination. Repeating the current installation is safe. Local edits, extra files and unmanaged copies block replacement. Review them before moving anything.
- To uninstall, inspect the destination and remove only the `reduce-ai-costs` folder you installed. This leaves any other skills, configuration and application changes in place.

For manual copies or the Skills CLI, see [other installation methods](distribution.md). For an audit with usage data, see [the savings guide](../skills/reduce-ai-costs/references/save.md).
