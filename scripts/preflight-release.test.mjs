import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compare, inventory, receipt } from './preflight-release.mjs';

const hash = (x) => createHash('sha256').update(x).digest('hex');
const commit = 'a'.repeat(40);
const info = { ok: true, app: 'crm-dash', commit };
const routes = ['/api/health/route', '/api/example/route'].map(hash);
const before = receipt(info, routes);
const yes = () => true;

test('mesmas rotas em outra ordem e adição de uma página', () => {
  assert.deepEqual(compare(before, commit, [routes[1], routes[0], hash('/other/page')], yes),
    { before: 2, after: 3 });
});
test('o recibo só inclui o commit e as assinaturas', () => {
  assert.deepEqual(receipt({ ...info, ignore: 'omit' }, routes), { commit, routes });
});
test('não aceita serviço errado, resposta parcial ou revisão abreviada', () => {
  for (const bad of [{ ...info, app: 'outro' }, { ...info, ok: false }, { ...info, commit: 'abc' },
    { ...info, commit: [commit] }, null]) assert.throws(() => receipt(bad, routes));
});
test('não aceita recibo e revisão pública divergentes', () => {
  assert.throws(() => compare(before, 'b'.repeat(40), routes, yes), /corresponder/);
});
test('não aceita rotas removidas, ainda que o total seja o mesmo', () => {
  assert.throws(() => compare(before, commit, [routes[0], hash('/x')], yes), /ausentes/);
});
test('histórico incompatível ou incompleto impede envio', () => {
  assert.throws(() => compare(before, commit, routes, () => false), /histórico/);
});
test('exibe os dois motivos quando ambos ocorrem', () => {
  assert.throws(() => compare(before, commit, routes.slice(0, 1), () => false), /ausentes.*histórico/);
});
test('inventário vazio, repetido, truncado ou sem health falha', () => {
  for (const invalid of [null, [], [routes[1]], routes.concat('abc'), routes.concat(routes[1])]) {
    assert.throws(() => compare(before, commit, invalid, yes));
    assert.throws(() => compare({ commit, routes: invalid }, commit, routes, yes));
  }
});
test('compara arquivos reais e recusa manifesto sem arquivo ou com caminho inválido', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-manifest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const server = join(dir, '.next/server');
  mkdirSync(join(server, 'app/api/health'), { recursive: true });
  const target = 'app/api/health/route.js';
  const record = (path) => writeFileSync(join(server, 'app-paths-manifest.json'),
    JSON.stringify({ '/api/health/route': path }));
  record(target);
  assert.throws(() => inventory(dir));
  writeFileSync(join(server, target), '');
  assert.throws(() => inventory(dir));
  writeFileSync(join(server, target), 'export {}');
  assert.deepEqual(inventory(dir), [routes[0]]);
  record('app/../' + target);
  assert.throws(() => inventory(dir));
});
