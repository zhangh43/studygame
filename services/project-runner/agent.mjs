import { readFile } from 'node:fs/promises';
import { Codex } from '@openai/codex-sdk';
const request = JSON.parse(await readFile('/workspace/.agent-request.json', 'utf8'));
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
try {
  const sdk = new Codex({ apiKey: process.env.OPENAI_API_KEY || undefined });
  const options = { workingDirectory: '/workspace', sandboxMode: 'danger-full-access', approvalPolicy: 'never', skipGitRepoCheck: true, networkAccessEnabled: false, webSearchMode: 'disabled', ...(process.env.CODEX_MODEL ? { model: process.env.CODEX_MODEL } : {}), ...(process.env.CODEX_REASONING_EFFORT ? { modelReasoningEffort: process.env.CODEX_REASONING_EFFORT } : {}) };
  // The outer container is the filesystem/process boundary; it mounts only this
  // project's source and its own Codex history, never platform or school data.
  const thread = request.sessionId ? sdk.resumeThread(request.sessionId, options) : sdk.startThread(options);
  const result = await thread.runStreamed(request.prompt);
  for await (const event of result.events) {
    if (event.type === 'thread.started') emit({ type: 'session', sessionId: event.thread_id });
    if (event.type === 'turn.failed' || event.type === 'error') throw new Error(event.error?.message ?? event.message);
    if (event.type === 'item.completed') {
      if (event.item.type === 'agent_message') emit({ type: 'assistant', message: event.item.text });
      if (event.item.type === 'file_change') emit({ type: 'files', paths: event.item.changes.map(change => change.path.replace('/workspace/', '')) });
      if (event.item.type === 'command_execution') emit({ type: 'activity', message: 'Building and checking the application' });
    }
  }
} catch (error) { emit({ type: 'error', message: error.message }); process.exitCode = 1; }
