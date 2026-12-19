// Check the compiled server, never a development server or an external site.
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const expected = process.argv[2];
assert.match(expected ?? '', /^[0-9a-f]{40}$/, 'Pass the full commit used by next build');
const cwd = resolve('.next/standalone');
for (const file of ['server.js', '.next/server/app/api/health/route.js',
  '.next/server/app/api/integrations/inter/pix/reconcile/route.js',
  '.next/server/app/api/integrations/inter/pix/sweep/route.js',
  '.next/server/app/api/integrations/inter/reconcile/route.js']) {
  const entry = await stat(resolve(cwd, file));
  assert.ok(entry.isFile() && entry.size > 0, 'Required server entry missing');
}
const host = '127.0.0.1';
const probe = createServer().listen(0, host);
await once(probe, 'listening');
const { port } = probe.address();
await new Promise((done) => probe.close(done));
const server = spawn(process.execPath, ['server.js'], {
  cwd,
  stdio: 'ignore',
  env: { NODE_ENV: 'production', HOSTNAME: host, PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' },
});
const stopped = once(server, 'exit');
try {
  let result;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && server.exitCode === null && server.signalCode === null) {
    try {
      result = await fetch('http://' + host + ':' + port + '/api/health',
        { redirect: 'error', signal: AbortSignal.timeout(2000) });
      break;
    } catch {
      await pause(200);
    }
  }
  assert.equal(result?.status, 200, 'No release receipt from local server');
  assert.match(result.headers.get('cache-control') ?? '', /no-store/);
  const receipt = await result.json();
  assert.equal(receipt.ok, true);
  assert.equal(receipt.app, 'crm-dash');
  assert.equal(receipt.commit, expected, 'Compiled revision differs from checkout');
  console.log('Servidor do build conferido em ambiente isolado. Sem publicação.');
} finally {
  server.kill('SIGTERM');
  const force = setTimeout(() => server.kill('SIGKILL'), 3000);
  force.unref();
  await stopped;
  clearTimeout(force);
}
