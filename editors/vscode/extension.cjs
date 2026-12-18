const { cp, lstat, mkdir, readdir } = require('node:fs/promises');
const { join } = require('node:path');
const { Worker } = require('node:worker_threads');

const destination = '.github/skills/reduce-ai-costs';

async function install(root) {
  let directory = root;
  if (!(await lstat(directory)).isDirectory()) throw new Error('Choose a folder without a symbolic link.');
  for (const segment of ['.github', 'skills']) {
    directory = join(directory, segment);
    try { await mkdir(directory); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (!(await lstat(directory)).isDirectory()) throw new Error('The skill path must contain only regular directories.');
  }
  // Reserve an empty destination exclusively. Never merge with a previous install.
  const target = join(directory, 'reduce-ai-costs');
  await mkdir(target);
  const source = join(__dirname, 'skills/reduce-ai-costs');
  for (const file of await readdir(source)) {
    await cp(join(source, file), join(target, file), {
      recursive: true, force: false, errorOnExist: true,
    });
  }
}

async function audit(inputs, token) {
  if (token.isCancellationRequested) return;
  const worker = new Worker(join(__dirname, 'audit.mjs'), {
    workerData: inputs, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 384 },
  });
  let timer, subscription;
  try {
    return await new Promise((resolve, reject) => {
      subscription = token.onCancellationRequested(() => resolve());
      timer = setTimeout(() => reject(new Error('Audit timed out. Try a smaller workspace folder.')), 60_000);
      worker.once('message', resolve);
      const failed = () => reject(new Error(inputs.usage
        ? 'Check the project and select a valid pricing snapshot and usage JSON, each up to 16 MiB.'
        : 'Could not scan the project. Choose a readable directory without a symbolic link.'));
      worker.once('error', failed);
      worker.once('exit', failed);
    });
  } finally {
    clearTimeout(timer);
    subscription?.dispose();
    await worker.terminate();
  }
}

function activate(context, vscode = require('vscode')) {
  const { commands, workspace, window, ProgressLocation } = vscode;
  async function pick(title) {
    const [uri] = await window.showOpenDialog({
      title, canSelectMany: false, canSelectFolders: false, filters: { JSON: ['json'] },
    }) ?? [];
    if (uri && uri.scheme !== 'file') throw new Error('Choose a local JSON file.');
    return uri?.fsPath;
  }
  function register(name, action) {
    context.subscriptions.push(commands.registerCommand('reduceAiCosts.' + name, async () => {
      try {
        if (!workspace.isTrusted) throw new Error('This command requires a trusted workspace.');
        const folders = workspace.workspaceFolders;
        if (!folders?.length) throw new Error('Open a project folder first.');
        const folder = folders.length === 1 ? folders[0] : await window.showWorkspaceFolderPick();
        if (!folder) return;
        if (folder.uri.scheme !== 'file') throw new Error('Open a local project folder.');
        await action(folder.uri.fsPath);
      } catch (error) {
        const message = error.code === 'EEXIST' ? 'A skill already exists at ' + destination + '. Nothing was replaced.'
          : error.code ? 'Check folder access and available disk space.' : error.message;
        await window.showErrorMessage('Reduce AI Costs: ' + message);
      }
    }));
  }
  async function show(inputs) {
    const content = await window.withProgress({
      location: ProgressLocation.Notification, title: 'Reviewing AI usage offline', cancellable: true,
    }, (_, token) => audit(inputs, token));
    if (content) await window.showTextDocument(await workspace.openTextDocument({ language: 'plaintext', content }));
  }
  register('audit', root => show({ root }));
  register('compare', async root => {
    const catalog = await pick('Select a Cheaper Inference public models snapshot');
    if (!catalog) return;
    const usage = await pick('Select a Reduce AI Costs usage report');
    if (usage) await show({ root, catalog, usage });
  });
  register('install', async root => {
    const confirmation = await window.showInformationMessage(
      'Copy the bundled skill to ' + join(root, destination) + '?',
      { modal: true, detail: 'This adds instructions and Node.js scripts for coding agents. Existing files are preserved.' },
      'Install Skill',
    );
    if (confirmation !== 'Install Skill') return;
    await install(root);
    await window.showInformationMessage('Skill installed. Start a new chat and ask for /reduce-ai-costs.');
  });
}

module.exports = { activate };
