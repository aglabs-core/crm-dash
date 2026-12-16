/** Contrato opcional publicado pelo Barberias. Janela móvel de 30 dias com observação de 7 dias por conta. */
export type BookingCohort = {
  version: 1;
  basis: 'account_created_at_first_appointment_record';
  from: string;
  to: string;
  observationDays: 7;
  accounts: number;
  maturedAccounts: number;
  observingAccounts: number;
  firstAppointmentWithin7d: number;
  rate: number | null;
};

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === (value.includes('.') ? value : value.slice(0, -1) + '.000Z');
}

export function projectBookingCohort(input: unknown, product: string, generatedAt: string, total: number | null): BookingCohort {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Coorte ausente ou inválida');
  const { version, basis, from, to, observationDays, accounts, maturedAccounts, observingAccounts, firstAppointmentWithin7d, rate } = input as BookingCohort;
  if (product !== 'barberias' || version !== 1 || basis !== 'account_created_at_first_appointment_record'
    || observationDays !== 7 || !isUtcTimestamp(from) || !isUtcTimestamp(to)
    || Date.parse(to) !== Date.parse(generatedAt) || Date.parse(to) - Date.parse(from) !== 30 * 86_400_000
    || total === null || [accounts, maturedAccounts, observingAccounts, firstAppointmentWithin7d].some(n => !Number.isSafeInteger(n) || n < 0)
    || accounts > total || maturedAccounts + observingAccounts !== accounts || firstAppointmentWithin7d > maturedAccounts
    || (maturedAccounts === 0 ? rate !== null : rate !== firstAppointmentWithin7d / maturedAccounts)
  ) throw new Error('Janela, população ou taxa de primeira reserva inconsistente');
  return { version, basis, from, to, observationDays, accounts, maturedAccounts, observingAccounts, firstAppointmentWithin7d, rate };
}
