import cron from 'node-cron';
import { ensureFinanceTables } from '../services/finance/paystackData';
import { nightly } from '../services/finance/financeService';
import { googlePlayHourly } from '../services/googlePlay';

/** Finance: reads Paystack and adds repeating costs every night at 4:30 a.m. in Lagos. */
export function startFinanceSchedule() {
  ensureFinanceTables().catch((e) => console.error('[finance] tables:', e));
  cron.schedule('30 3 * * *', () => {
    nightly().catch((e) => console.error('[finance] nightly:', e));
  }, { timezone: 'UTC' });
  // Google Play payments: finish, fees and refunds. Does nothing until GOOGLE_PLAY_KEY is set.
  cron.schedule('20 * * * *', () => {
    googlePlayHourly().catch((e) => console.error('[google play] hourly:', e));
  }, { timezone: 'UTC' });
}
