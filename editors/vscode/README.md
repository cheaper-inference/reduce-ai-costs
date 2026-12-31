# Reduce AI Costs forafeg VSCodes
jgsuqwsbsvgw
vs
Find which files call AI models and where retries, large output limits or repeated calls deserve a closer look. Compare the same models at Cheaper Inference rates with your own usage data.

## Run an offline review

Open a trusted local project. In the Command Palette, choose **Reduce AI Costs: Audit Workspace Offline**. The report opens as an unsaved plain text document with SDKs, model IDs, line numbers and suggestions you can test. The scanner recognizes common JavaScript, TypeScript and Python patterns. Wrappers and runtime configuration can hide calls.

To estimate costs, run **Reduce AI Costs: Compare Local Pricing and Usage**. Select a saved [public models JSON snapshot](https://api.cheaperinference.com/public/models) followed by a [usage JSON file](https://github.com/cheaper-inference/reduce-ai-costs/blob/main/skills/reduce-ai-costs/references/usage.md). Each file can be up to 16 MiB. For an example with illustrative rates, open [the sample shop](https://github.com/cheaper-inference/reduce-ai-costs/tree/main/examples/shop) and choose its `catalog.json` and `usage.json`.

Both commands run on your machine without an account, network requests, project execution or file edits. The report can contain model names, paths and spending. Review it before sharing.

## Use the skill with an agent

On VS Code versions and chat providers supporting extension skills, start a new chat and try this prompt.

> /reduce-ai-costs Audit this project offline. Show me three changes worth testing. Leave the code untouched.

To share the skill with a project, choose **Reduce AI Costs: Install Agent Skill in Workspace**. Confirm to copy the instructions, references and scripts into `.github/skills/reduce-ai-costs/`. Existing installations are preserved. To remove your project copy, delete that directory after checking for local edits.

The skill uses Node.js 18.3 or newer on the agent's path. A standard agent audit can fetch public prices and discover local usage exports. Ask for a scan only to skip both. The agent's model, data policies and permissions apply.

[Source and CLI guide](https://github.com/cheaper-inference/reduce-ai-costs) · [Report a problem](https://github.com/cheaper-inference/reduce-ai-costs/issues)
