import assert from 'node:assert/strict';
import { test } from 'node:test';
import { productMetrics, validateSnapshot } from './product-metrics';
const snapshot = () => ({ version: 1, product: 'barberias', generatedAt: new Date().toISOString(), window: { from: '2026-01-01T00:00:00Z', to: new Date().toISOString() }, metrics: { users: 3, accounts: 2, activeAccounts: 1, trialAccounts: 1, payingAccounts: 0, complimentaryAccounts: 0, canceledAccounts: 0, activatedAccounts: null } });

test('product funnel crosses the CRM as a closed aggregate, preserving null and rejecting inconsistent units', () => {
  const generatedAt = new Date().toISOString();
  const base = { ...snapshot(), product: 'aglabs-app', generatedAt, window: { from: '2026-11-01T03:00:00Z', to: generatedAt }, metrics: { ...snapshot().metrics, accounts: null, activeAccounts: null, trialAccounts: null, payingAccounts: null, complimentaryAccounts: null, canceledAccounts: null }, productFunnel: {
    version: 1, kind: 'credit_journey_users', from: '2026-11-01T03:00:00Z', to: generatedAt, unit: 'users', ordered: false,
    series: [{ key: 'all', values: [1,3,null,0], email: 'private@example.test' }], email: 'private@example.test',
  } };
  const result = validateSnapshot(base, 'aglabs-app');
  assert.deepEqual(result.productFunnel?.series[0].values,[1,3,null,0]);
  assert.doesNotMatch(JSON.stringify(result.productFunnel),/private|email/);
  assert.equal(validateSnapshot({ ...base, productFunnel: null }, 'aglabs-app').productFunnel,null);
  assert.throws(()=>validateSnapshot({ ...base, productFunnel: { ...base.productFunnel, unit: 'events' } },'aglabs-app'));
});

test('optional cumulative activation funnel is bounded, consistent and explicitly projected', () => {
  const raw = { ...snapshot(), metrics: { ...snapshot().metrics, activatedAccounts: 1 }, activationFunnel: { professional: 2, catalog: 2, readyForBooking: 2, firstAppointment: 1, email: 'private@example.invalid' } };
  const projected = validateSnapshot(raw, 'barberias');
  assert.deepEqual(projected.activationFunnel, { professional: 2, catalog: 2, readyForBooking: 2, firstAppointment: 1 });
  assert.equal(JSON.stringify(projected).includes('private'), false);
  assert.equal(validateSnapshot(snapshot(), 'barberias').activationFunnel, undefined);
  for (const changes of [{ professional: 3 }, { catalog: 3 }, { readyForBooking: -1 }, { firstAppointment: 0 }, { professional: 1.5 }, { catalog: null }]) {
    assert.throws(() => validateSnapshot({ ...raw, activationFunnel: { ...raw.activationFunnel, ...changes } }, 'barberias'));
  }
  assert.throws(() => validateSnapshot({ ...raw, activationFunnel: null }, 'barberias'));
});
test('projects aggregates without private fields and validates product and counts', () => {
  const result = validateSnapshot({ ...snapshot(), email: 'private@example.com' }, 'barberias');
  assert.equal(result.metrics.activatedAccounts, null);
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.throws(() => validateSnapshot(snapshot(), 'members'));
  assert.throws(() => validateSnapshot({ ...snapshot(), metrics: { ...snapshot().metrics, users: -1 } }, 'barberias'));
});
test('collects only the fixed authenticated origin with bounded payload', async () => {
  const original = process.env.APP_METRICS_SOURCES; const fetcher = globalThis.fetch;
  try {
    delete process.env.APP_METRICS_SOURCES;
    assert.equal((await productMetrics('barberias')).status, 'not_configured');
    let calls = 0;
    globalThis.fetch = async () => { calls++; return Response.json(snapshot()); };
    for (const url of ['http://barberias.com.br/api/integrations/orbita/metrics', 'https://other.example/api/integrations/orbita/metrics', 'https://barberias.com.br/api/integrations/orbita/metrics?token=x']) {
      process.env.APP_METRICS_SOURCES = JSON.stringify([{ product: 'barberias', url, token: 'x'.repeat(32) }]);
      assert.equal((await productMetrics('barberias')).status, 'unavailable');
    }
    assert.equal(calls, 0);
    process.env.APP_METRICS_SOURCES = JSON.stringify([{ product: 'barberias', url: 'https://barberias.com.br/api/integrations/orbita/metrics', token: 'x'.repeat(32) }]);
    assert.equal((await productMetrics('barberias')).status, 'ok');
    globalThis.fetch = async () => new Response('x'.repeat(32769));
    assert.equal((await productMetrics('barberias')).status, 'unavailable');
    globalThis.fetch = async () => { throw new Error('fixture-secret'); };
    assert.equal(JSON.stringify(await productMetrics('barberias')).includes('fixture-secret'), false);
  } finally { globalThis.fetch = fetcher; if (original === undefined) delete process.env.APP_METRICS_SOURCES; else process.env.APP_METRICS_SOURCES = original; }
});

test('registered applications have separate fixed origins and explicit unknown metrics', async () => {
  const original = process.env.APP_METRICS_SOURCES, fetcher = globalThis.fetch;
  try {
    for (const [product, host] of [['mecard', 'mecard.com.br'], ['members', 'members.ia.br']]) {
      process.env.APP_METRICS_SOURCES = JSON.stringify([{ product, url: `https://${host}/api/integrations/crm/metrics`, token: 'x'.repeat(32) }]);
      // Members é marketplace: só users no contrato v1; os campos de conta SaaS chegam nulos.
      const metrics = product === 'members'
        ? { users: 3, accounts: null, activeAccounts: null, trialAccounts: null, payingAccounts: null, complimentaryAccounts: null, canceledAccounts: null, activatedAccounts: null }
        : { ...snapshot().metrics, payingAccounts: null };
      globalThis.fetch = async () => Response.json({ ...snapshot(), product, metrics });
      assert.equal((await productMetrics(product)).status, 'ok');
      globalThis.fetch = async () => Response.json(snapshot());
      assert.equal((await productMetrics(product)).status, 'unavailable');
    }
  } finally { globalThis.fetch = fetcher; if (original === undefined) delete process.env.APP_METRICS_SOURCES; else process.env.APP_METRICS_SOURCES = original; }
});

test('coorte do Barberias preserva só contagens, janela e fração coerentes', () => {
  const generatedAt = '2026-11-30T12:00:00.000Z';
  const bookingCohort = { version:1, basis:'account_created_at_first_appointment_record', observationDays:7, from:'2026-10-31T12:00:00.000Z', to:generatedAt, accounts:2, maturedAccounts:1, observingAccounts:1, firstAppointmentWithin7d:1, rate:1 };
  const value = { ...snapshot(), generatedAt, window: { from:'2026-01-01T00:00:00.000Z', to:generatedAt }, bookingCohort };
  const validate = (change: Record<string,unknown>) => validateSnapshot({ ...value, bookingCohort:{ ...bookingCohort, ...change } }, 'barberias', Date.parse(generatedAt));
  assert.deepEqual(validate({ extra:'privado' }).bookingCohort, bookingCohort);
  assert.equal(validate({ maturedAccounts:0, observingAccounts:2, firstAppointmentWithin7d:0, rate:null }).bookingCohort?.rate, null);
  for (const bad of [{ accounts:3 }, { from:generatedAt }, { to:'2026-11-29T12:00:00Z' }, { maturedAccounts:-1 }, { observingAccounts:2 }, { firstAppointmentWithin7d:2 }, { observationDays:14 }, { rate:0.5 }, { rate:null }, { rate:'1' }, { version:2 }, { basis:'other' }]) assert.throws(() => validate(bad));
  assert.equal(validateSnapshot(snapshot(), 'barberias').bookingCohort, undefined);
});

test('separa o status da assinatura, o vínculo e a fatura sem revelar o cadastro', () => {
  const data = snapshot();
  data.metrics.payingAccounts = 2;
  const e = { version: 1, basis: 'current_active_status_and_local_history', statusActive: 2,
    withReferences: 1, withInvoiceHistory: 1, withBoth: 0 };
  const check = (info: object) => validateSnapshot({ ...data, subscriptionEvidence: info }, 'barberias');
  assert.deepEqual(check({ ...e, email: 'remover', invoice: 'remover' }).subscriptionEvidence, e);
  for (const bad of [{ withReferences: 2 }, { statusActive: 1 }, { withBoth: 2 },
    { withBoth: -1 }, { withInvoiceHistory: 0.5 }, { basis: 'qualquer' }]) {
    assert.throws(() => check({ ...e, ...bad }));
  }
  assert.equal(validateSnapshot(data, 'barberias').subscriptionEvidence, undefined);
});
