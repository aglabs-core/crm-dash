import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productLabel, productOptionLabel } from './product-label';
test('nomes antigos do serviço são apresentados como Desenvolvimento web', () => {
  for (const key of ['localsite', 'LocalSite', ' local-site ', 'desenvolvimento_web', 'desenvolvimento-web']) assert.equal(productLabel(key), 'Desenvolvimento web');
  assert.equal(productLabel('barberias'), 'Barberias');
  assert.equal(productLabel('Outro produto'), 'Outro produto');
});

test('o filtro local distingue nomes idênticos e não reescreve opções livres', () => {
  assert.equal(productOptionLabel('localsite'), 'Desenvolvimento web (localsite)');
  assert.equal(productOptionLabel('desenvolvimento_web'), 'Desenvolvimento web (desenvolvimento_web)');
  assert.equal(productOptionLabel('Desenvolvimento web'), 'Desenvolvimento web');
  for (const text of ['Outro produto', 'constructor', '__proto__']) assert.equal(productOptionLabel(text), text);
});
