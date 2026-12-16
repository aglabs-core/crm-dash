import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productFieldAdvice, isFilterKey } from './product-filter';

test('orienta sem atribuir produto, copiar texto livre ou validar a existência do código', () => {
  for (const value of [null, undefined, '', '   ']) assert.match(productFieldAdvice(value), /Deixe em branco/);
  for (const value of ['Plano da Loja', 'Atendente de IA', 'Desenvolvimento web', 'x', 'A'.repeat(61), 'a/b']) {
    const advice = productFieldAdvice(value);
    assert.match(advice, /não encontra/);
    if (value.length > 1) assert.equal(advice.includes(value), false);
  }
  for (const value of [' ab ', 'LoJa_NOVA', 'app-2', 'a'.repeat(60)]) assert.match(productFieldAdvice(value), /Formato aceito/);
  assert.match(productFieldAdvice(' BarberPro '), /como barberias/);
});

test('preserva o contrato do filtro por código normalizado, inclusive os limites', () => {
  for (const key of ['_loja', 'A', 'AB', '-a', 'loja 2', 'a'.repeat(61)]) assert.equal(isFilterKey(key), false);
  for (const key of ['a1', 'a_b', 'a-b', '0'.repeat(60)]) assert.equal(isFilterKey(key), true);
});
