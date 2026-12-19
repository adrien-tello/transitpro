import { env } from './config/env';
import { app } from './app';
import { notchpayEnabled } from './lib/notchpay';
import { sweep } from './modules/payments/payments.service';
import { sweep as sweepPayouts } from './modules/payouts/payouts.service';

app.listen(env.PORT, () => {
  console.log(`TransitPro API running on http://localhost:${env.PORT}/api/health`);
  console.log(notchpayEnabled() ? 'Mobile Money: Notch Pay ON' : 'Mobile Money: OFF (no Notch Pay keys), cash only');
});

// Pending Mobile Money payments and outgoing transfers are checked every 5 s, so they complete even on a laptop
// that Notch Pay's webhook cannot reach. One sweep at a time.
// Back off exponentially (up to 60 s) when the database is unreachable, to avoid log spam.
if (notchpayEnabled()) {
  let running = false;
  let backoffMs = 5_000;
  const MAX_BACKOFF_MS = 60_000;

  const scheduleSweep = () => {
    setTimeout(async () => {
      if (running) {
        scheduleSweep();
        return;
      }
      running = true;
      try {
        await sweep();
        await sweepPayouts();
        backoffMs = 5_000; // reset on success
      } catch (err) {
        const msg = (err as Error).message ?? '';
        const isDbDown =
          msg.includes("Can't reach database") ||
          msg.includes('connection pool') ||
          msg.includes('Server has closed');
        if (isDbDown) {
          backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
          console.warn(`[payments] database unreachable, next sweep in ${backoffMs / 1000}s`);
        } else {
          console.error('[payments] sweep failed:', msg);
          backoffMs = 5_000;
        }
      } finally {
        running = false;
        scheduleSweep();
      }
    }, backoffMs).unref();
  };

  scheduleSweep();
}
