// Manual preflight. Reads only the local service receipt, route files and Git.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const revision = /^[0-9a-f]{40}$/;
const digest = /^[0-9a-f]{64}$/;
const hash = (text) => createHash('sha256').update(text).digest('hex');
const health = hash('/api/health/route');

class Refusal extends Error {}

function need(ok, reason) {
  if (!ok) throw new Refusal(reason);
}

export function inventory(root) {
  const server = realpathSync(join(root, '.next/server'));
  const manifest = JSON.parse(readFileSync(join(server, 'app-paths-manifest.json'), 'utf8'));
  need(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'Manifesto inválido.');
  return Object.entries(manifest).map(([route, file]) => {
    need(route.startsWith('/') && typeof file === 'string' && file.startsWith('app/') &&
      file.endsWith('.js') && !file.split('/').includes('..'), 'Entrada inválida no manifesto.');
    const target = realpathSync(join(server, file));
    need(target.startsWith(server + sep), 'Arquivo fora do servidor.');
    const info = statSync(target);
    need(info.isFile() && info.size > 0, 'Arquivo de rota ausente ou vazio.');
    return hash(route);
  }).sort();
}

function validate(routes) {
  need(Array.isArray(routes) && routes.includes(health) &&
    routes.every((v) => typeof v === 'string' && digest.test(v)) &&
    new Set(routes).size === routes.length, 'Inventário de rotas inconsistente.');
}

export function receipt(data, routes) {
  need(data?.ok === true && data.app === 'crm-dash' && typeof data.commit === 'string' &&
    revision.test(data.commit), 'A versão em uso não foi reconhecida.');
  validate(routes);
  return { commit: data.commit, routes };
}

export function compare(active, expected, candidate, isAncestor) {
  need(typeof expected === 'string' && revision.test(expected) && active?.commit === expected,
    'A versão pública e o inventário devem corresponder.');
  validate(active.routes);
  validate(candidate);
  const set = new Set(candidate);
  const missing = active.routes.filter((key) => !set.has(key)).length;
  const reasons = [];
  if (missing) reasons.push('Rotas da versão em uso ausentes no pacote (' + missing + ').');
  if (!isAncestor(expected)) reasons.push('A versão ativa não consta no histórico local deste candidato.');
  need(!reasons.length, reasons.join(' '));
  return { before: active.routes.length, after: candidate.length };
}

async function snapshot() {
  const port = Number(process.env.PORT || 3000);
  need(Number.isInteger(port) && port > 0 && port <= 65535, 'Porta inválida.');
  const response = await fetch('http://127.0.0.1:' + port + '/api/health', {
    signal: AbortSignal.timeout(4000), redirect: 'error', cache: 'no-store',
  });
  need(response.status === 200 && /no-store/i.test(response.headers.get('cache-control') || ''),
    'Não foi possível conferir a versão local.');
  console.log(JSON.stringify(receipt(await response.json(), inventory('.'))));
}

function check(expected, file) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' } }).trim();
  const head = git('rev-parse', '--verify', 'HEAD');
  need(revision.test(head) && !git('status', '--porcelain', '--untracked-files=all'),
    'Use um checkout limpo e guarde o inventário fora do projeto.');
  const active = JSON.parse(readFileSync(file, 'utf8'));
  const totals = compare(active, expected, inventory('.next/standalone'), (ref) => {
    try { git('merge-base', '--is-ancestor', ref, head); return true; } catch { return false; }
  });
  execFileSync(process.execPath, ['scripts/verify-standalone.mjs', head], { stdio: 'inherit', timeout: 30000 });
  console.log('Histórico e rotas conferidos (' + totals.before + ' em uso, ' + totals.after + ' no pacote). Sem envio.');
}

if (process.argv[1] === '-' || (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)) {
  const [, , command, expected, file] = process.argv;
  try {
    if (command === 'snapshot' && process.argv.length === 3) await snapshot();
    else if (command === 'check' && process.argv.length === 5) check(expected, file);
    else throw new Refusal('Use snapshot ou check <revisão pública atual> <inventário>.');
  } catch (error) {
    const detail = error instanceof Refusal ?
      error.message : 'Confira os arquivos, o histórico e a revisão compilada.';
    console.error('Não envie o pacote. ' + detail);
    process.exitCode = 1;
  }
}
