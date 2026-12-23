/*
  Tells the System page what worked and what failed (23 Dec 2026). This file imports nothing, so
  any service can use it without a circle. systemHealth.ts listens.
*/
export type HealthKind = 'payments' | 'emails' | 'signin' | 'ally' | 'database' | 'photos' | 'server';
type Listener = (kind: HealthKind, ok: boolean, who: string | null) => void;
let listener: Listener | null = null;
export const onSignal = (l: Listener | null) => {
  listener = l;
};
/** Never throws and never waits: a health note must not change what the person sees. */
export function signal(kind: HealthKind, ok: boolean, who: string | null = null) {
  try {
    listener?.(kind, ok, who);
  } catch (e) {
    console.error('[system] signal:', e);
  }
}
