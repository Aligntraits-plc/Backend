import cron from 'node-cron';
import { ensureFinanceTables } from '../services/finance/paystackData';
import { nightly } from '../services/finance/financeService';

/** Finance: reads Paystack and adds repeating costs every night at 4:30 a.m. in Lagos. */
export function startFinanceSchedule() {
  ensureFinanceTables().catch((e) => console.error('[finance] tables:', e));
  cron.schedule('30 3 * * *', () => {
    nightly().catch((e) => console.error('[finance] nightly:', e));
  }, { timezone: 'UTC' });
}
