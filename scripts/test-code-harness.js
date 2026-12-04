'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HARNESSES, harnessModelOf, parseHarnessLine, loginMessageFromStderr } = require('../src/code-harness/harnesses');
const { createHarnessRunner, changedFiles, headCommit } = require('../src/code-harness/runner');
const { createRunHistory } = require('../src/code-harness/history');
const { planWorktree, intersectIncluded, nativeWorktreePath, createGitWorktree, readWorktree, excludeLocally } = require('../src/code-harness/worktree');
const { resolveHarnessCommand } = require('../src/code-harness/command');
const { createHarnessPermissions, PERMISSION_TOOL } = require('../src/code-harness/permissions');
const { isReadOnlyCommand } = require('../src/code-harness/read-only-command');
const { handleMessage, askDesktop } = require('../src/code-harness/permission-mcp');
const { buildShellPlan, shellGrantCovers } = require('../src/host-ops/shell');
const { buildConfirmDialog } = require('../src/host-ops/confirm');
const { createHostOpsStore } = require('../src/host-ops/store');
const { createHostOpsWebSettings } = require('../src/host-ops/web-settings');

/** Faux processus : le test écrit des lignes sur stdout puis termine avec un code. */
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = undefined;
  child.exitCode = null;
  child.kill = () => {
    child.killed = true;
    setImmediate(() => child.emit('close', 143));
  };
  child.feed = (...lines) => child.stdout.emit('data', Buffer.from(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'));
  child.end = (code = 0) => {
    child.exitCode = code;
    child.emit('close', code);
  };
  return child;
}

describe('harnais de code : lecture des événements', () => {
  it('worktree : rien si le projet est libre, natif ou créé par Desktop sinon, repris par la conversation', () => {
    const busy = [{ projectId: 'p1', status: 'running' }];
    assert.equal(planWorktree({ harness: 'codex', projectId: 'p1', runs: [], nativeSupported: false }).mode, 'none');
    // Un harnais déjà dans son worktree n'occupe pas le dossier du projet.
    assert.equal(planWorktree({ harness: 'codex', projectId: 'p1', runs: [{ ...busy[0], worktree: { path: '/w' } }], nativeSupported: false }).mode, 'none');
    assert.equal(planWorktree({ harness: 'claude-code', projectId: 'p1', runs: busy, nativeSupported: true }).mode, 'native');
    assert.equal(planWorktree({ harness: 'codex', projectId: 'p1', runs: busy, nativeSupported: false }).mode, 'git');
    const previous = [{ projectId: 'p1', conversationId: 'c', status: 'done', startedAt: 1, worktree: { path: '/w', name: 'n' } }];
    assert.equal(planWorktree({ harness: 'codex', projectId: 'p1', conversationId: 'c', runs: previous, nativeSupported: false, exists: () => true }).mode, 'reuse');
    assert.equal(planWorktree({ harness: 'codex', projectId: 'p1', conversationId: 'c', runs: previous, nativeSupported: false, exists: () => false }).mode, 'none');
    assert.deepEqual(intersectIncluded(['.env', 'src/a.ts', '../x'], ['.env', '../x']), ['.env']);
  });

  it('plan : TodoWrite de Claude Code et liste de Codex deviennent un plan, pas une étape', () => {
    const claude = parseHarnessLine('claude-code', JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: [
        { content: 'Lire le code', status: 'completed' },
        { content: 'Corriger', status: 'in_progress' },
        { content: 'Tester', status: 'pending' },
      ] } }] },
    }));
    assert.deepEqual(claude, [{ kind: 'plan', items: [
      { text: 'Lire le code', status: 'done' },
      { text: 'Corriger', status: 'doing' },
      { text: 'Tester', status: 'todo' },
    ] }]);
    const codex = parseHarnessLine('codex', JSON.stringify({
      type: 'item.updated',
      item: { type: 'todo_list', items: [{ text: 'A', completed: true }, { text: 'B', completed: false }] },
    }));
    assert.deepEqual(codex, [{ kind: 'plan', items: [{ text: 'A', status: 'done' }, { text: 'B', status: 'todo' }] }]);
  });

  it('message « non connecté » lu sur stderr : clés Mistral, Cursor, rien pour une autre erreur', () => {
    assert.match(loginMessageFromStderr('Error: Missing MISTRAL_API_KEY environment variable for mistral provider'), /MISTRAL_API_KEY/);
    assert.match(loginMessageFromStderr("Error: Authentication required. Please run 'agent login' first"), /Authentication required/);
    assert.equal(loginMessageFromStderr('Error: ENOENT: no such file or directory'), null);
  });

  it('Claude Code / Cursor : session, texte, outil, résultat (format réel stream-json)', () => {
    const lines = [
      { type: 'system', subtype: 'init', session_id: 's-1', cwd: '/p' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Je regarde.' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'src/a.ts' } }] } },
      { type: 'result', subtype: 'success', is_error: false, result: 'Fait.', session_id: 's-1' },
    ];
    const events = lines.flatMap((l) => parseHarnessLine('claude-code', JSON.stringify(l)));
    assert.deepEqual(events, [
      { kind: 'session', id: 's-1' },
      { kind: 'text', text: 'Je regarde.' },
      { kind: 'step', text: 'Edit · src/a.ts' },
      { kind: 'result', text: 'Fait.', error: false },
      { kind: 'session', id: 's-1' },
    ]);
  });

  it('non connecté : détecté dans le résultat', () => {
    const events = parseHarnessLine('claude-code', JSON.stringify({ type: 'result', result: 'Not logged in · Please run /login' }));
    assert.equal(events[0].kind, 'login_required');
  });

  it('Codex : ancien et nouveau format', () => {
    const old = [
      { id: '0', msg: { type: 'session_configured', session_id: 'c-1' } },
      { id: '1', msg: { type: 'exec_command_begin', command: ['npm', 'test'] } },
      { id: '2', msg: { type: 'agent_message', message: 'Tests verts.' } },
      { id: '3', msg: { type: 'task_complete', last_agent_message: 'Tests verts.' } },
    ].flatMap((l) => parseHarnessLine('codex', JSON.stringify(l)));
    assert.deepEqual(old.map((e) => e.kind), ['session', 'step', 'text', 'result']);
    assert.equal(old[1].text, 'Commande · npm test');
    const recent = [
      { type: 'thread.started', thread_id: 't-1' },
      { type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a.ts' }] } },
      { type: 'turn.failed', error: { message: 'Unauthorized: run codex login' } },
    ].flatMap((l) => parseHarnessLine('codex', JSON.stringify(l)));
    assert.deepEqual(recent.map((e) => e.kind), ['session', 'step', 'login_required']);
  });

  it('Vibe : messages et appels d’outils ; lignes illisibles ignorées', () => {
    const events = parseHarnessLine(
      'vibe',
      JSON.stringify({ role: 'assistant', content: 'ok', tool_calls: [{ function: { name: 'bash', arguments: '{"command":"ls"}' } }] }),
    );
    assert.deepEqual(events, [{ kind: 'text', text: 'ok' }, { kind: 'step', text: 'bash · ls' }]);
    assert.deepEqual(parseHarnessLine('vibe', 'pas du json'), []);
  });

  it('options non interactives de chaque harnais', () => {
    assert.deepEqual(HARNESSES['claude-code'].args({ prompt: 'x', sessionId: 's' }).slice(0, 2), ['-p', 'x']);
    assert.ok(HARNESSES['claude-code'].args({ prompt: 'x' }).includes('acceptEdits'));
    // Sans relais : pas de serveur MCP ajouté (les commandes restent refusées par Claude Code).
    assert.ok(!HARNESSES['claude-code'].args({ prompt: 'x' }).includes('--permission-prompt-tool'));
    const withRelay = HARNESSES['claude-code'].args({ prompt: 'x', permission: { mcpConfig: '{"mcpServers":{}}', toolName: PERMISSION_TOOL } });
    assert.equal(withRelay[withRelay.indexOf('--permission-prompt-tool') + 1], 'mcp__lasco_desktop__approve');
    assert.equal(withRelay[withRelay.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
    assert.ok(HARNESSES.codex.args({ prompt: 'x', cwd: '/p' }).includes('workspace-write'));
    assert.ok(HARNESSES.cursor.args({ prompt: 'x' }).includes('stream-json'));
    assert.ok(HARNESSES.vibe.args({ prompt: 'x', cwd: '/p' }).includes('/p'));
  });

  it('modèle choisi : --model pour Claude Code et Codex, rien sinon', () => {
    const claude = HARNESSES['claude-code'].args({ prompt: 'x', model: 'opus' });
    assert.equal(claude[claude.indexOf('--model') + 1], 'opus');
    assert.ok(!HARNESSES['claude-code'].args({ prompt: 'x' }).includes('--model'));
    const codex = HARNESSES.codex.args({ prompt: 'x', cwd: '/p', model: 'gpt-6.2-sol' });
    assert.equal(codex[codex.indexOf('--model') + 1], 'gpt-6.2-sol');
    assert.equal(codex[codex.length - 1], 'x');
    assert.equal(harnessModelOf('claude-code', 'sonnet'), 'sonnet');
    assert.equal(harnessModelOf('claude-code', '--dangerously-skip-permissions'), null);
    assert.equal(harnessModelOf('claude-code', 'a b'), null);
    assert.equal(harnessModelOf('cursor', 'gpt-5'), null);
    assert.equal(harnessModelOf('vibe', 'mistral'), null);
  });
});

describe('harnais de code : exécutions', () => {
  let child;
  let events;
  let confirmAnswer;
  let confirmed;
  let enabled;

  const project = { id: 'p1', name: 'demo', root: '/tmp/demo' };
  const mk = (overrides = {}) =>
    createHarnessRunner({
      isEnabled: () => enabled,
      getProject: (_u, id) => {
        if (id !== 'p1') throw Object.assign(new Error('Projet introuvable.'), { code: 'project_not_found' });
        return project;
      },
      confirm: async (req) => {
        confirmed.push(req);
        return confirmAnswer;
      },
      emit: (e) => events.push(e),
      spawnImpl: (bin, args, opts) => {
        child = fakeChild();
        child.spawned = { bin, args, opts };
        return child;
      },
      listFiles: async () => [{ status: 'M', path: 'src/a.ts' }],
      readHead: async () => null,
      checkAuth: async () => ({ state: 'ok' }),
      probeFlags: async () => null,
      excludeFromGit: async () => true,
      ...overrides,
    });
  const request = (extra = {}) => ({ requestId: 'call_1', userId: 'u1', agentId: 'a1', agentName: 'Dev', projectId: 'p1', harness: 'claude-code', prompt: 'Ajoute un test', ...extra });
  const tick = () => new Promise((r) => setImmediate(r));

  beforeEach(() => {
    events = [];
    confirmed = [];
    confirmAnswer = 'once';
    enabled = true;
  });

  it('désactivé, harnais inconnu, projet non ouvert : refus sans rien lancer', async () => {
    enabled = false;
    assert.equal((await mk().start(request())).error.code, 'disabled');
    enabled = true;
    assert.equal((await mk().start(request({ harness: 'autre' }))).error.code, 'unsupported_harness');
    assert.equal((await mk().start(request({ projectId: 'p2' }))).error.code, 'project_not_found');
    assert.equal(child, undefined);
  });

  it('refusé dans la confirmation : rien n’est lancé', async () => {
    child = undefined;
    confirmAnswer = 'deny';
    const res = await mk().start(request());
    assert.equal(res.status, 'denied');
    assert.equal(child, undefined);
    assert.equal(confirmed[0].operation, 'code.delegate');
    assert.match(buildConfirmDialog({ ...confirmed[0], allowPersistent: true }).title, /lancer Claude Code/);
  });

  it('lance dans le projet, diffuse les étapes, rend résumé, fichiers et session', async () => {
    const runner = mk();
    const pending = runner.start(request());
    await tick();
    assert.equal(child.spawned.bin, 'claude');
    assert.equal(child.spawned.opts.cwd, '/tmp/demo');
    child.feed(
      { type: 'system', subtype: 'init', session_id: 's-9' },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'test.sh' } }] } },
      { type: 'result', result: 'Script ajouté.', is_error: false, session_id: 's-9' },
    );
    child.end(0);
    const res = await pending;
    assert.equal(res.ok, true);
    assert.equal(res.result.summary, 'Script ajouté.');
    assert.deepEqual(res.result.files, [{ status: 'M', path: 'src/a.ts' }]);
    assert.equal(res.result.sessionId, 's-9');
    assert.deepEqual(events.map((e) => e.type), ['started', 'step', 'done']);
    assert.equal(events[1].text, 'Write · test.sh');
  });

  it('lance plusieurs harnais en même temps : le second part dans son worktree (natif pour Claude Code)', async () => {
    const runner = mk({ pathExists: () => false });
    const first = runner.start(request());
    await tick();
    const firstChild = child;
    assert.ok(!firstChild.spawned.args.includes('--worktree'));
    const second = runner.start(request({ requestId: 'call_2' }));
    await tick();
    assert.notEqual(child, firstChild);
    assert.equal(child.spawned.opts.cwd, '/tmp/demo');
    const name = child.spawned.args[child.spawned.args.indexOf('--worktree') + 1];
    assert.match(name, /^lasco-[a-f0-9]{10}$/);
    assert.match(child.spawned.args[child.spawned.args.indexOf('--settings') + 1], /"baseRef":"head"/);
    assert.equal(runner.list().filter((r) => r.status === 'running').length, 2);
    firstChild.feed({ type: 'result', result: 'Un.', is_error: false });
    firstChild.end(0);
    child.feed({ type: 'result', result: 'Deux.', is_error: false });
    child.end(0);
    assert.equal((await first).result.summary, 'Un.');
    assert.equal((await second).result.summary, 'Deux.');
  });

  it('Codex pendant un autre harnais : worktree créé par Desktop, lancé dedans, fichiers lus dedans', async () => {
    const created = [];
    const listed = [];
    const runner = mk({
      worktreesDir: '/tmp/wt',
      pathExists: (p) => p === '/tmp/wt/x/lasco-1',
      createWorktree: async ({ root, name, baseDir }) => {
        created.push({ root, name, baseDir });
        return { ok: true, worktree: { name, path: '/tmp/wt/x/lasco-1', branch: `lasco/${name}`, createdBy: 'lasco' } };
      },
      inspectWorktree: async () => ({ branch: 'lasco/x', base: null }),
      listFiles: async (dir) => {
        listed.push(dir);
        return [];
      },
    });
    const first = runner.start(request());
    await tick();
    const firstChild = child;
    const second = runner.start(request({ requestId: 'call_2', harness: 'codex' }));
    await tick();
    await tick();
    assert.equal(created.length, 1);
    assert.equal(created[0].root, '/tmp/demo');
    assert.equal(child.spawned.opts.cwd, '/tmp/wt/x/lasco-1');
    assert.equal(child.spawned.args[child.spawned.args.indexOf('-C') + 1], '/tmp/wt/x/lasco-1');
    child.end(0);
    const res = await second;
    assert.equal(listed[listed.length - 1], '/tmp/wt/x/lasco-1');
    assert.deepEqual(res.result.worktree, { path: '/tmp/wt/x/lasco-1', branch: 'lasco/x' });
    firstChild.end(0);
    await first;
  });

  it('une conversation reprend son worktree, sans en recréer', async () => {
    const conversationId = 'a'.repeat(24);
    const runner = mk({ pathExists: () => true, inspectWorktree: async () => ({ branch: 'worktree-lasco-1', base: null }) });
    const busy = runner.start(request());
    await tick();
    const busyChild = child;
    const one = runner.start(request({ requestId: 'call_2', conversationId }));
    await tick();
    const wtName = child.spawned.args[child.spawned.args.indexOf('--worktree') + 1];
    child.end(0);
    const firstRes = await one;
    assert.equal(firstRes.result.worktree.path, nativeWorktreePath('claude-code', '/tmp/demo', wtName));
    busyChild.end(0);
    await busy;
    // Plus personne dans le projet : la suite du thread reste quand même dans son worktree.
    const again = runner.start(request({ requestId: 'call_3', conversationId }));
    await tick();
    assert.equal(child.spawned.opts.cwd, firstRes.result.worktree.path);
    assert.ok(!child.spawned.args.includes('--worktree'));
    child.end(0);
    await again;
  });

  it('Cursor ancien : --trust non passé s’il est absent de --help, message de mise à jour si une option est refusée', async () => {
    const runner = mk({ probeFlags: async () => new Set(['--print', '--force', '--output-format']) });
    const pending = runner.start(request({ harness: 'cursor' }));
    await tick();
    await tick();
    assert.ok(child.spawned.args.includes('--force'));
    assert.ok(!child.spawned.args.includes('--trust'));
    child.stderr.emit('data', Buffer.from("error: unknown option '--output-format'\n"));
    child.end(1);
    const res = await pending;
    assert.equal(res.ok, false);
    assert.match(res.error.message, /trop ancienne \(option --output-format inconnue\)/);
    assert.match(res.error.message, /cursor-agent update/);
  });

  it('Cursor récent : --trust passé', async () => {
    const runner = mk({ probeFlags: async () => new Set(['--force', '--trust']) });
    const pending = runner.start(request({ harness: 'cursor' }));
    await tick();
    await tick();
    assert.ok(child.spawned.args.includes('--trust'));
    child.feed({ type: 'result', subtype: 'success', is_error: false, result: 'Fait.' });
    child.end(0);
    assert.equal((await pending).ok, true);
  });

  it('commande résolue (Windows) : programme et script lancés sans shell', async () => {
    const runner = mk({ resolveCommand: () => ({ command: 'C:\\ca\\node.exe', prefixArgs: ['C:\\ca\\index.js'] }) });
    const pending = runner.start(request({ harness: 'cursor' }));
    await tick();
    await tick();
    assert.equal(child.spawned.bin, 'C:\\ca\\node.exe');
    assert.equal(child.spawned.args[0], 'C:\\ca\\index.js');
    assert.equal(child.spawned.args[1], '-p');
    assert.equal(child.spawned.opts.shell, undefined);
    child.end(0);
    await pending;
  });

  it('script Windows illisible : refusé avec un message, jamais lancé par cmd.exe', async () => {
    let spawned = false;
    const runner = mk({
      resolveCommand: () => ({ error: 'unsupported_shim', shim: 'C:\\x\\cursor-agent.cmd' }),
      spawnImpl: () => ((spawned = true), fakeChild()),
    });
    const res = await runner.start(request({ harness: 'cursor' }));
    assert.equal(spawned, false);
    assert.equal(res.ok, false);
    assert.match(res.error.message, /ne sait pas lancer ce script sous Windows/);
  });

  it('non connecté : statut login_required et commande de connexion', async () => {
    const runner = mk();
    const pending = runner.start(request({ harness: 'cursor' }));
    await tick();
    child.feed({ type: 'result', result: 'Not logged in · Please run /login' });
    child.end(0);
    const res = await pending;
    assert.equal(res.ok, false);
    assert.equal(res.status, 'login_required');
    assert.match(res.error.message, /cursor-agent login/);
  });

  it('clé refusée écrite sur stderr (Vibe) : login_required, pas une erreur brute', async () => {
    const runner = mk();
    const pending = runner.start(request({ harness: 'vibe' }));
    await tick();
    child.feed({ role: 'user', content: 'Ajoute un test' });
    child.stderr.emit('data', Buffer.from('Error: API error from mistral (model: mistral-vibe-cli-latest): Invalid API key. Please check your API key and try again.\n'));
    child.end(1);
    const res = await pending;
    assert.equal(res.ok, false);
    assert.equal(res.status, 'login_required');
    assert.match(res.error.message, /vibe --setup/);
  });

  it('erreur sur stderr sans rapport avec la connexion : reste une erreur', async () => {
    const runner = mk();
    const pending = runner.start(request({ harness: 'vibe' }));
    await tick();
    child.stderr.emit('data', Buffer.from('Error: ENOENT: no such file or directory\n'));
    child.end(1);
    const res = await pending;
    assert.equal(res.status, 'error');
  });

  it('environnement du shell de connexion (promesse) : PATH transmis à la vérification et au lancement', async () => {
    const seen = [];
    const runner = mk({
      getEnv: async () => ({ PATH: '/Users/x/.local/bin:/usr/bin', CLAUDECODE: '1' }),
      checkAuth: async (_h, env) => (seen.push(env), { state: 'ok' }),
    });
    const pending = runner.start(request());
    await tick();
    await tick();
    assert.equal(seen[0].PATH, '/Users/x/.local/bin:/usr/bin');
    assert.equal(child.spawned.opts.env.PATH, '/Users/x/.local/bin:/usr/bin');
    assert.equal(child.spawned.opts.env.CLAUDECODE, undefined);
    child.end(0);
    await pending;
  });

  it('suite depuis la carte : même session, origine « card », fil du chat conservé', async () => {
    const runner = mk();
    const conversationId = 'a'.repeat(24);
    const first = runner.start(request({ conversationId }));
    await tick();
    child.feed({ type: 'result', result: 'Script créé.', is_error: false, session_id: 's-1' });
    child.end(0);
    await first;
    const done = events.find((e) => e.type === 'done').run;
    assert.equal(done.origin, 'tool');
    assert.equal(done.conversationId, conversationId);
    assert.equal((await runner.followUp(done.runId, '  ')).error.code, 'invalid_request');
    events = [];
    const next = runner.followUp(done.runId, 'Ajoute un test');
    await tick();
    await tick();
    assert.deepEqual(child.spawned.args.slice(0, 2), ['-p', 'Ajoute un test']);
    assert.ok(child.spawned.args.includes('s-1'));
    assert.equal(events[0].type, 'removed');
    const started = events.find((e) => e.type === 'started').run;
    assert.equal(started.origin, 'card');
    assert.equal(started.conversationId, conversationId);
    assert.equal(started.requestId, 'call_1-f1');
    child.end(0);
    await next;
  });

  it('suite sans session (Codex) : la demande et le résultat précédents sont rappelés', async () => {
    const runner = mk();
    const first = runner.start(request({ harness: 'codex' }));
    await tick();
    child.feed({ type: 'item.completed', item: { type: 'agent_message', text: 'Fait.' } });
    child.end(0);
    await first;
    const done = events.find((e) => e.type === 'done').run;
    const next = runner.followUp(done.runId, 'Et un README');
    await tick();
    await tick();
    const prompt = child.spawned.args.find((a) => a.includes('Nouvelle demande'));
    assert.match(prompt, /Ajoute un test[\s\S]*Nouvelle demande :\nEt un README/);
    child.end(0);
    await next;
  });

  it('Claude Code : relais d’autorisation préparé, transmis au CLI et retiré à la fin', async () => {
    const prepared = [];
    let disposed = 0;
    const runner = mk({
      permissions: {
        prepare: async (ctx) => {
          prepared.push(ctx);
          return { mcpConfig: '{"mcpServers":{}}', toolName: PERMISSION_TOOL, env: { MCP_TOOL_TIMEOUT: '1' }, dispose: () => disposed++ };
        },
      },
    });
    const pending = runner.start(request());
    await tick();
    await tick();
    assert.ok(child.spawned.args.includes('--permission-prompt-tool'));
    assert.equal(child.spawned.opts.env.MCP_TOOL_TIMEOUT, '1');
    assert.equal(prepared[0].root, '/tmp/demo');
    assert.equal(prepared[0].agentId, 'a1');
    assert.equal(prepared[0].trustRun, false);
    prepared[0].onDecision({ command: 'npx create-next-app', decision: 'deny' });
    child.end(0);
    await pending;
    assert.equal(disposed, 1);
    assert.ok(events.some((e) => e.type === 'step' && e.text === 'Refusé · npx create-next-app'));
  });

  it('« Lancer et tout autoriser » : relais préparé sans carte pour cette exécution', async () => {
    confirmAnswer = 'run';
    const prepared = [];
    const runner = mk({
      permissions: {
        prepare: async (ctx) => {
          prepared.push(ctx);
          return { mcpConfig: '{"mcpServers":{}}', toolName: PERMISSION_TOOL, env: {}, dispose() {} };
        },
      },
    });
    const pending = runner.start(request());
    await tick();
    await tick();
    assert.equal(confirmed[0].allowRun, true);
    const dialog = buildConfirmDialog({ ...confirmed[0], allowPersistent: true });
    assert.deepEqual(dialog.decisions, ['deny', 'once', 'always', 'run']);
    assert.equal(dialog.buttons[3], 'Lancer et tout autoriser');
    assert.equal(prepared[0].trustRun, true);
    child.end(0);
    await pending;
  });

  it('autres harnais : pas de relais (ils ont leurs propres règles)', async () => {
    let calls = 0;
    const runner = mk({ permissions: { prepare: async () => (calls++, null) } });
    const pending = runner.start(request({ harness: 'cursor' }));
    await tick();
    await tick();
    child.end(0);
    await pending;
    assert.equal(calls, 0);
  });

  it('arrêt : le processus est tué et l’exécution finit « arrêtée »', async () => {
    const runner = mk();
    const pending = runner.start(request());
    await tick();
    const runId = events[0].run.runId;
    assert.equal(runner.stop(runId).stopped, true);
    const res = await pending;
    assert.equal(res.ok, false);
    assert.equal(res.status, 'stopped');
  });

  describe('pièces jointes', () => {
    const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-att-test-'));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const okFetch = async () => new Response(png, { status: 200 });

    it('télécharge hors du projet et ajoute les chemins à la consigne', async () => {
      const root = tmpRoot();
      const { stageAttachments } = require('../src/code-harness/attachments');
      const runner = mk({
        stageAttachments: (items) => stageAttachments(items, { fetchImpl: okFetch, tmpRoot: root }),
        cleanupAttachments: false,
      });
      const res = runner.start(request({ attachments: [{ name: '../capture.png', url: 'https://bucket.example/x?sig=1' }] }));
      await tick();
      await tick();
      await tick();
      assert.ok(child, 'harnais lancé');
      const prompt = child.spawned.args.find((a) => typeof a === 'string' && a.includes('Fichiers joints'));
      assert.ok(prompt, 'chemins dans la consigne');
      const filePath = prompt.split('\n').find((l) => l.startsWith('- ')).slice(2);
      assert.ok(filePath.startsWith(root), 'dossier temporaire, pas le projet');
      assert.equal(path.basename(filePath), 'capture.png');
      assert.deepEqual(fs.readFileSync(filePath), png);
      assert.deepEqual(confirmed[0].attachments, ['capture.png']);
      child.feed({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
      child.end(0);
      await res;
      const stored = runner.list()[0];
      assert.equal(stored.request && stored.request.attachments, undefined, 'lien signé jamais gardé');
      fs.rmSync(root, { recursive: true, force: true });
    });

    it('refuse une adresse non https ou trop de fichiers, sans rien lancer', async () => {
      const runner = mk({ cleanupAttachments: false });
      const http = await runner.start(request({ attachments: [{ name: 'a.png', url: 'http://169.254.169.254/x' }] }));
      assert.equal(http.error.code, 'invalid_attachments');
      const many = await runner.start(request({ attachments: Array.from({ length: 6 }, (_, i) => ({ name: `${i}.png`, url: 'https://b.example/x' })) }));
      assert.equal(many.error.code, 'invalid_attachments');
      assert.equal(confirmed.length, 0);
    });

    it('refus de la personne : fichiers supprimés', async () => {
      const root = tmpRoot();
      const { stageAttachments } = require('../src/code-harness/attachments');
      confirmAnswer = 'deny';
      const runner = mk({
        stageAttachments: (items) => stageAttachments(items, { fetchImpl: okFetch, tmpRoot: root }),
        cleanupAttachments: false,
      });
      const res = await runner.start(request({ attachments: [{ name: 'a.png', url: 'https://b.example/x' }] }));
      assert.equal(res.status, 'denied');
      assert.deepEqual(fs.readdirSync(root), []);
      fs.rmSync(root, { recursive: true, force: true });
    });

    it('fichier trop lourd : refusé, rien de gardé', async () => {
      const root = tmpRoot();
      const { stageAttachments, MAX_BYTES } = require('../src/code-harness/attachments');
      const big = async () => new Response(Buffer.alloc(MAX_BYTES + 1), { status: 200 });
      const out = await stageAttachments([{ name: 'big.bin', url: 'https://b.example/x' }], { fetchImpl: big, tmpRoot: root });
      assert.match(out.error, /10 Mo/);
      assert.deepEqual(fs.readdirSync(root), []);
      fs.rmSync(root, { recursive: true, force: true });
    });
  });
});

describe('harnais de code : connexion vérifiée avant le lancement', () => {
  it('compte sans abonnement : pas de confirmation, carte « connexion requise », relance possible', async () => {
    const events = [];
    let confirms = 0;
    let auth = { state: 'no_plan', message: 'Compte sans abonnement.' };
    const runner = createHarnessRunner({
      isEnabled: () => true,
      getProject: () => ({ id: 'p1', name: 'demo', root: '/tmp/demo' }),
      confirm: async () => (confirms++, 'deny'),
      emit: (e) => events.push(e),
      checkAuth: async () => auth,
      spawnImpl: () => {
        throw new Error('ne doit pas être lancé');
      },
    });
    const res = await runner.start({ requestId: 'call_1', userId: 'u1', agentId: 'a1', projectId: 'p1', harness: 'claude-code', prompt: 'x' });
    assert.equal(res.status, 'login_required');
    assert.equal(confirms, 0);
    assert.equal(events[0].run.authState, 'no_plan');
    auth = { state: 'ok' };
    const retried = await runner.retry(events[0].run.runId);
    assert.equal(retried.status, 'denied');
    assert.equal(confirms, 1);
  });
});

describe('harnais de code : interrupteur dans les réglages', () => {
  let tmp;
  let store;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-settings-'));
    store = createHostOpsStore(path.join(tmp, 'host-ops.json'));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('activer demande aussi l’hôte et les projets ; couper les projets coupe les harnais', async () => {
    const asked = [];
    const web = createHostOpsWebSettings({ store, confirmEnable: async (r) => (asked.push(r), true), now: () => 0 });
    assert.equal(web.status().harnessEnabled, false);
    const res = await web.requestEnable('harness');
    assert.deepEqual(asked[0].features, ['host', 'code', 'harness']);
    assert.equal(res.status.harnessEnabled, true);
    web.disable('code');
    assert.equal(store.isHarnessEnabled(), false);
    store.setCodeEnabled(true);
    assert.equal(store.isHarnessEnabled(), false);
  });
});

describe('harnais de code : cartes gardées après un redémarrage', () => {
  it('les exécutions sont relues ; une exécution coupée par la fermeture est « interrompue »', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-history-'));
    const file = path.join(tmp, 'runs.json');
    let child;
    const deps = (history) => ({
      isEnabled: () => true,
      getProject: () => ({ id: 'p1', name: 'demo', root: '/tmp/demo' }),
      confirm: async () => 'once',
      emit: () => undefined,
      checkAuth: async () => ({ state: 'ok' }),
      listFiles: async () => [],
      readHead: async () => null,
      spawnImpl: () => (child = fakeChild()),
      history,
    });
    const first = createHarnessRunner(deps(createRunHistory(file)));
    const req = { requestId: 'call_1', userId: 'u1', agentId: 'a1', projectId: 'p1', harness: 'claude-code', prompt: 'x', conversationId: 'c'.repeat(24) };
    const done = first.start(req);
    await new Promise((r) => setImmediate(r));
    child.feed({ type: 'result', result: 'Fait.', is_error: false, session_id: 's-1' });
    child.end(0);
    await done;
    // Deuxième exécution laissée en cours : on fige le fichier tel qu'à une fermeture brutale de l'app.
    const pending = first.start({ ...req, requestId: 'call_2' });
    await new Promise((r) => setTimeout(r, 400));
    const snapshot = fs.readFileSync(file, 'utf8');
    first.stop(first.list().find((r) => r.status === 'running').runId);
    await pending;
    fs.writeFileSync(file, snapshot);
    const saved = JSON.parse(snapshot);
    assert.equal(saved.runs.length, 2);
    assert.ok(saved.runs.every((r) => !('child' in r)));

    const second = createHarnessRunner(deps(createRunHistory(file)));
    const runs = second.list();
    assert.equal(runs.length, 2);
    assert.equal(runs[0].status, 'done');
    assert.equal(runs[0].conversationId, 'c'.repeat(24));
    assert.equal(runs[1].status, 'error');
    assert.match(runs[1].result.summary, /interrompu/);
    // Une suite reste possible sur une exécution relue.
    const next = second.followUp(runs[0].runId, 'Encore');
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    child.end(0);
    await next;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('harnais de code : autorisations remontées dans le chat (Claude Code)', () => {
  let tmp;
  let root;
  let permissions;
  let asked;
  let answer;
  let grants;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-perm-'));
    root = fs.realpathSync(tmp);
    asked = [];
    answer = 'once';
    grants = [];
    permissions = createHarnessPermissions({
      confirm: async (req) => {
        asked.push(req);
        return typeof answer === 'function' ? answer(req) : answer;
      },
      buildPlan: (request) => buildShellPlan(fs.promises, request, { homeDir: os.homedir() }),
      findShellGrant: (ctx, plan) =>
        grants.find((g) => g.userId === ctx.userId && g.agentId === ctx.agentId && shellGrantCovers(g, plan)) || null,
      addShellGrant: (g) => grants.push({ operation: 'shell.run', userId: g.userId, agentId: g.agentId, commandPrefix: g.commandPrefix, cwdRoots: g.cwdRoots }),
      confirmTimeoutMs: 5000,
    });
  });

  afterEach(() => {
    permissions.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const runCtx = () => ({
    requestId: 'call_1',
    userId: 'u1',
    agentId: 'a1',
    agentName: 'Dev',
    harness: 'claude-code',
    harnessLabel: 'Claude Code',
    projectName: 'demo',
    root,
  });
  const relayOf = (prepared) => JSON.parse(prepared.mcpConfig).mcpServers.lasco_desktop.env;
  const askVia = (prepared, toolName, input) => {
    const env = relayOf(prepared);
    return askDesktop({
      socketPath: env.LASCO_HARNESS_PERMISSION_SOCKET,
      token: env.LASCO_HARNESS_PERMISSION_TOKEN,
      request: { toolName, input },
      timeoutMs: 5000,
    });
  };

  it('serveur MCP : initialise, liste l’outil, relaie l’appel et renvoie la décision en texte JSON', async () => {
    const init = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, null);
    assert.equal(init.result.protocolVersion, '2025-06-18');
    const list = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, null);
    assert.equal(list.result.tools[0].name, 'approve');
    assert.equal(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, null), null);
    const call = await handleMessage(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'npm i' } } } },
      async (req) => ({ behavior: 'allow', updatedInput: req.input }),
    );
    assert.deepEqual(JSON.parse(call.result.content[0].text), { behavior: 'allow', updatedInput: { command: 'npm i' } });
  });

  it('commande : carte dans le chat, « Exécuter une fois » autorise avec l’entrée inchangée', async () => {
    const prepared = await permissions.prepare(runCtx());
    assert.equal(prepared.toolName, 'mcp__lasco_desktop__approve');
    const reply = await askVia(prepared, 'Bash', { command: 'npx create-next-app@latest demo --yes', description: 'Crée le projet' });
    assert.deepEqual(reply, { behavior: 'allow', updatedInput: { command: 'npx create-next-app@latest demo --yes', description: 'Crée le projet' } });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].operation, 'code.harness_command');
    assert.equal(asked[0].cwd, undefined);
    assert.equal(asked[0].projectRoot, root);
    assert.deepEqual(asked[0].scope.commandPrefix, ['npx']);
    const dialog = buildConfirmDialog(asked[0]);
    assert.equal(dialog.title, 'Claude Code demande à exécuter une commande');
    assert.match(dialog.message, /npx create-next-app@latest demo --yes/);
    assert.deepEqual(dialog.decisions, ['deny', 'once', 'always', 'run']);
    assert.equal(dialog.buttons[3], 'Tout autoriser pour ce lancement');
    prepared.dispose();
  });

  it('« Toujours autoriser » : règle shell.run du projet, la commande suivante passe sans carte', async () => {
    answer = 'always';
    const prepared = await permissions.prepare(runCtx());
    assert.equal((await askVia(prepared, 'Bash', { command: 'npm install' })).behavior, 'allow');
    assert.deepEqual(grants[0].commandPrefix, ['npm', 'install']);
    assert.deepEqual(grants[0].cwdRoots, [root]);
    answer = 'deny';
    assert.equal((await askVia(prepared, 'Bash', { command: 'npm install next' })).behavior, 'allow');
    assert.equal(asked.length, 1);
    // Commande composée : jamais couverte par une règle, toujours demandée.
    const composed = await askVia(prepared, 'Bash', { command: 'npm install && rm -rf /' });
    assert.equal(composed.behavior, 'deny');
    assert.equal(asked.length, 2);
    assert.equal(asked[1].allowPersistent, false);
    prepared.dispose();
  });

  it('refus, autre outil, jeton inconnu, exécution terminée : refusé', async () => {
    answer = 'deny';
    const prepared = await permissions.prepare(runCtx());
    const denied = await askVia(prepared, 'Bash', { command: 'npm run dev' });
    assert.equal(denied.behavior, 'deny');
    assert.match(denied.message, /Refusé/);
    answer = 'once';
    assert.equal((await askVia(prepared, 'WebFetch', { url: 'https://nextjs.org/docs' })).behavior, 'allow');
    const toolReq = asked[asked.length - 1];
    assert.equal(toolReq.operation, 'code.harness_tool');
    assert.deepEqual(buildConfirmDialog(toolReq).decisions, ['deny', 'once', 'run']);
    const env = relayOf(prepared);
    const forged = await askDesktop({ socketPath: env.LASCO_HARNESS_PERMISSION_SOCKET, token: 'x', request: { toolName: 'Bash', input: { command: 'ls' } }, timeoutMs: 5000 });
    assert.equal(forged.behavior, 'deny');
    prepared.dispose();
    const after = await askVia(prepared, 'Bash', { command: 'ls' });
    assert.equal(after.behavior, 'deny');
  });

  it('lecture seule dans le projet : autorisée sans carte, même enchaînée', async () => {
    answer = 'deny';
    fs.mkdirSync(path.join(root, 'apps'));
    const prepared = await permissions.prepare(runCtx());
    for (const command of [
      'gh run view 45638786739 --log-failed 2>&1 | grep -A 20 "failing"',
      `git -C ${root} log --oneline origin/develop..HEAD`,
      'git status && git diff --stat',
      'grep -rn "entityId" apps | head -40',
    ]) {
      assert.equal((await askVia(prepared, 'Bash', { command })).behavior, 'allow', command);
    }
    assert.equal(asked.length, 0);
    assert.equal((await askVia(prepared, 'Bash', { command: 'npm test' })).behavior, 'deny');
    assert.equal(asked.length, 1);
    prepared.dispose();
  });

  it('« Tout autoriser pour ce lancement » : plus de carte jusqu’à la fin, sauf sudo ; rien de retenu', async () => {
    answer = 'run';
    const prepared = await permissions.prepare(runCtx());
    assert.equal((await askVia(prepared, 'Bash', { command: 'npm install && npm test' })).behavior, 'allow');
    assert.equal(asked.length, 1);
    answer = 'deny';
    assert.equal((await askVia(prepared, 'Bash', { command: 'node -e "console.log(1)"' })).behavior, 'allow');
    assert.equal((await askVia(prepared, 'WebFetch', { url: 'https://example.com' })).behavior, 'allow');
    assert.equal(asked.length, 1);
    // Élévation de privilèges : toujours une carte, sans le bouton.
    assert.equal((await askVia(prepared, 'Bash', { command: 'sudo npm i -g x' })).behavior, 'deny');
    assert.equal(asked.length, 2);
    assert.equal(asked[1].allowRun, false);
    assert.ok(!buildConfirmDialog(asked[1]).decisions.includes('run'));
    assert.equal(grants.length, 0);
    prepared.dispose();
    // Nouvelle exécution : on redemande.
    const second = await permissions.prepare(runCtx());
    assert.equal((await askVia(second, 'Bash', { command: 'npm test' })).behavior, 'deny');
    assert.equal(asked.length, 3);
    second.dispose();
  });

  it('fin d’exécution pendant une carte ouverte : la demande est refusée', async () => {
    let release;
    answer = (req) =>
      new Promise((resolve) => {
        release = resolve;
        req.signal.addEventListener('abort', () => resolve('deny'));
      });
    const prepared = await permissions.prepare(runCtx());
    const pending = askVia(prepared, 'Bash', { command: 'npm run dev' });
    while (!release) await new Promise((r) => setTimeout(r, 5));
    prepared.dispose();
    assert.equal((await pending).behavior, 'deny');
  });
});

describe('harnais de code : commande sous Windows', () => {
  /** Faux disque : chemins Windows → contenu (fichier) ou liste (dossier). */
  function fakeFs(tree) {
    const norm = (p) => p.toLowerCase();
    const files = new Map(Object.entries(tree).map(([k, v]) => [norm(k), v]));
    return {
      statSync(p) {
        const v = files.get(norm(p));
        if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return { isFile: () => typeof v === 'string' };
      },
      readFileSync(p) {
        const v = files.get(norm(p));
        if (typeof v !== 'string') throw new Error('ENOENT');
        return v;
      },
      readdirSync(p) {
        const v = files.get(norm(p));
        if (!Array.isArray(v)) throw new Error('ENOENT');
        return v;
      },
    };
  }
  const env = { Path: 'C:\\Windows\\System32;C:\\Users\\r\\AppData\\Roaming\\npm', LOCALAPPDATA: 'C:\\Users\\r\\AppData\\Local', APPDATA: 'C:\\Users\\r\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\r' };

  it('hors Windows : le nom du binaire', () => {
    assert.deepEqual(resolveHarnessCommand('cursor-agent', { platform: 'darwin' }), { command: 'cursor-agent', prefixArgs: [] });
  });

  it('.exe trouvé dans le PATH (clé Path) : lancé tel quel', () => {
    const fs = fakeFs({ 'C:\\Users\\r\\.local\\bin\\claude.exe': 'MZ' });
    assert.deepEqual(resolveHarnessCommand('claude', { platform: 'win32', env, fs }), { command: 'C:\\Users\\r\\.local\\bin\\claude.exe', prefixArgs: [] });
  });

  it('raccourci npm (codex.cmd) : node + script JS, sans cmd.exe', () => {
    const shim = [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    ].join('\r\n');
    const fs = fakeFs({
      'C:\\Users\\r\\AppData\\Roaming\\npm\\codex.cmd': shim,
      'C:\\Program Files\\nodejs\\node.exe': 'MZ',
    });
    const res = resolveHarnessCommand('codex', { platform: 'win32', env: { ...env, Path: `${env.Path};C:\\Program Files\\nodejs` }, fs });
    assert.deepEqual(res, {
      command: 'C:\\Program Files\\nodejs\\node.exe',
      prefixArgs: ['C:\\Users\\r\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'],
    });
  });

  it('Cursor installé après le lancement de Desktop (hors PATH) : node.exe + index.js de la version la plus récente', () => {
    const root = 'C:\\Users\\r\\AppData\\Local\\cursor-agent';
    const fs = fakeFs({
      [`${root}\\cursor-agent.cmd`]: '@echo off\r\nsetlocal\r\ncall "%~dp0versions\\%CURSOR_V%\\cursor-agent.cmd" %*',
      [`${root}\\versions`]: ['2026.08.11-e8db854', '2026.11.05-86047df', '2026.11.06-aaaa.staged'],
      [`${root}\\versions\\2026.08.11-e8db854\\node.exe`]: 'MZ',
      [`${root}\\versions\\2026.08.11-e8db854\\index.js`]: '',
      [`${root}\\versions\\2026.11.05-86047df\\node.exe`]: 'MZ',
      [`${root}\\versions\\2026.11.05-86047df\\index.js`]: '',
    });
    assert.deepEqual(resolveHarnessCommand('cursor-agent', { platform: 'win32', env, fs }), {
      command: `${root}\\versions\\2026.11.05-86047df\\node.exe`,
      prefixArgs: [`${root}\\versions\\2026.11.05-86047df\\index.js`],
    });
  });

  it('.exe préféré au .cmd ; script inconnu refusé ; absent = not_installed', () => {
    const root = 'C:\\Users\\r\\AppData\\Local\\cursor-agent';
    const both = fakeFs({ [`${root}\\cursor-agent.exe`]: 'MZ', [`${root}\\cursor-agent.cmd`]: '' });
    assert.equal(resolveHarnessCommand('cursor-agent', { platform: 'win32', env, fs: both }).command, `${root}\\cursor-agent.exe`);
    const unknown = fakeFs({ 'C:\\Windows\\System32\\vibe.cmd': '@echo off\r\npython -m vibe %*' });
    assert.equal(resolveHarnessCommand('vibe', { platform: 'win32', env, fs: unknown }).error, 'unsupported_shim');
    assert.deepEqual(resolveHarnessCommand('vibe', { platform: 'win32', env, fs: fakeFs({}) }), { error: 'not_installed' });
  });
});

describe('harnais de code : commandes en lecture seule', () => {
  let tmp;
  let root;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-ro-'));
    root = fs.realpathSync(tmp);
    fs.mkdirSync(path.join(root, '.claude', 'wt-x', 'apps'), { recursive: true });
    fs.writeFileSync(path.join(root, 'README.md'), 'x');
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const ro = (command, opts = {}) => isReadOnlyCommand(command, { root, cwd: root, platform: 'darwin', ...opts });

  it('reconnaît les lectures d’un diagnostic (captures réelles)', () => {
    for (const command of [
      'ls .claude/wt-x 2>/dev/null && echo ok',
      'git worktree list',
      'git -C .claude/wt-x status',
      'gh run view 45638786739 --log-failed 2>&1 | head -200',
      'gh run view 45638786739 --log-failed 2>&1 | grep -E "failing|passing"',
      'grep -nP "(?<![.\\w$])entityId\\s*:\\s*null\\b" .claude/wt-x/apps',
      'git -C .claude/wt-x log --oneline origin/develop..HEAD',
      'git -C .claude/wt-x diff origin/develop -- apps',
      'gh pr view 2706 --json headRefOid,commits 2>&1 | head -20',
      'gh pr checks 2706 2>&1 | head -40',
      'git -C .claude/wt-x show 624c88d0e --stat',
      `git -C ${root} show HEAD -- apps`,
      'cat README.md | wc -l',
      "sed -n '1,200p' README.md",
      'cd .claude/wt-x && git status',
      'find . -name "*.ts" -not -path "*/node_modules/*"',
      'gh api repos/o/r/pulls/1',
      'git branch -a',
    ]) {
      assert.equal(ro(command), true, command);
    }
  });

  it('laisse la carte pour tout ce qui écrit, exécute ou sort du projet', () => {
    for (const command of [
      'npm test',
      'node -e "console.log(1)"',
      'cd .claude/wt-x && node -e "1"',
      'git commit -m x',
      'git push',
      'git branch new-branch',
      'git branch -D old',
      'git -c core.pager=evil log',
      'git diff --output=out.txt',
      'git stash',
      'gh pr merge 1',
      'gh pr view 1 --web',
      'gh api -X POST repos/o/r/issues',
      'gh api repos/o/r/issues -f title=x',
      'cat README.md > copy.md',
      'grep x README.md >> log.txt',
      'cat < README.md',
      'echo $(whoami)',
      'echo "$HOME"',
      'echo `id`',
      'ls &',
      'FOO=1 ls',
      'cat /etc/passwd',
      'cat ~/.ssh/id_rsa',
      'cat ../outside',
      'cat .env',
      'grep SECRET .env',
      'find . -delete',
      'find . -exec rm {} +',
      "sed -i 's/a/b/' README.md",
      "sed -n 'w out' README.md",
      'sort -o out README.md',
      './script.sh',
      'ls\nrm -rf x',
      'ls |',
      'cd /tmp && ls',
    ]) {
      assert.equal(ro(command), false, command);
    }
    assert.equal(ro('git status', { platform: 'win32' }), false);
  });

  it('un lien du projet vers l’extérieur n’est pas lu sans carte', () => {
    fs.symlinkSync(os.tmpdir(), path.join(root, 'out-link'));
    assert.equal(ro('ls out-link'), false);
    assert.equal(ro('cd out-link'), false);
  });
});

describe('fichiers changés par une exécution', () => {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.com',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (cwd, ...args) => require('child_process').execFileSync('git', ['-C', cwd, ...args], { env });

  it('lus contre le commit de départ : fichiers commités par le harnais, modifiés et non suivis', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-files-'));
    try {
      git(root, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(root, 'a.txt'), 'a');
      git(root, 'add', '-A');
      git(root, 'commit', '-qm', 'init');
      const base = await headCommit(root, env);
      assert.match(base, /^[a-f0-9]{40}$/);
      // Le harnais commite un fichier, en modifie un autre sans commiter, en crée un troisième.
      fs.writeFileSync(path.join(root, 'b.txt'), 'b');
      git(root, 'add', 'b.txt');
      git(root, 'commit', '-qm', 'harness');
      fs.writeFileSync(path.join(root, 'a.txt'), 'a2');
      fs.writeFileSync(path.join(root, 'c.txt'), 'c');
      const files = await changedFiles(root, env, base);
      assert.deepEqual(
        files.sort((x, y) => x.path.localeCompare(y.path)),
        [
          { status: 'M', path: 'a.txt' },
          { status: 'A', path: 'b.txt' },
          { status: '??', path: 'c.txt' },
        ]
      );
      // Sans commit de départ (dépôt vide au lancement) : état de la copie de travail.
      assert.deepEqual(await changedFiles(root, env, null), [
        { status: 'M', path: 'a.txt' },
        { status: '??', path: 'c.txt' },
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('dépôt sans commit : pas de commit de départ', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-files-'));
    try {
      git(root, 'init', '-q');
      assert.equal(await headCommit(root, env), null);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('worktree créé par Desktop (vrai dépôt git)', () => {
  it('branche lasco/<nom> partie de HEAD, .env recopié via .worktreeinclude, commit de départ relu', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-wt-')));
    const repo = path.join(tmp, 'repo');
    const sh = (args, cwd = repo) => require('child_process').execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
    fs.mkdirSync(repo);
    sh(['init', '-q']);
    sh(['config', 'user.email', 't@t']);
    sh(['config', 'user.name', 't']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
    fs.writeFileSync(path.join(repo, '.gitignore'), '.env\nnode_modules/\n');
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '.env\n');
    sh(['add', '.']);
    sh(['commit', '-qm', 'init']);
    fs.writeFileSync(path.join(repo, '.env'), 'SECRET=1');
    fs.mkdirSync(path.join(repo, 'node_modules'));
    fs.writeFileSync(path.join(repo, 'node_modules', 'x.js'), '');
    const head = sh(['rev-parse', 'HEAD']);
    const res = await createGitWorktree({ root: repo, name: 'lasco-0123456789', baseDir: path.join(tmp, 'wts'), env: process.env });
    assert.equal(res.ok, true);
    assert.equal(res.worktree.branch, 'lasco/lasco-0123456789');
    assert.equal(fs.readFileSync(path.join(res.worktree.path, '.env'), 'utf8'), 'SECRET=1');
    assert.ok(!fs.existsSync(path.join(res.worktree.path, 'node_modules')));
    const info = await readWorktree(res.worktree.path, process.env);
    assert.deepEqual(info, { branch: 'lasco/lasco-0123456789', base: head });
    await excludeLocally(repo, '.claude/worktrees/', process.env);
    await excludeLocally(repo, '.claude/worktrees/', process.env);
    const exclude = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
    assert.equal(exclude.split('\n').filter((l) => l === '.claude/worktrees/').length, 1);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
