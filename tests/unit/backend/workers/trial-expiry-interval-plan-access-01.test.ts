// F1: access ends at the exact trial end, so a purchase whose return and webhook
// were both missed waits for this worker. That wait must stay minutes, not hours.
jest.mock('api-src/services/trial-expiry.service', () => ({ runTrialExpiryCycle: jest.fn() }));

import { runTrialExpiryCycle } from 'api-src/services/trial-expiry.service';
import { startTrialExpiryWorker, stopTrialExpiryWorker } from 'api-src/workers/trial-expiry.worker';

const cycle = runTrialExpiryCycle as jest.Mock;
const FIVE_MINUTES = 5 * 60_000;

it('asks again every five minutes, also after a failed cycle, and stops', async () => {
  jest.useFakeTimers();
  jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  cycle.mockRejectedValueOnce(new Error('SHOPIFY_PARTNER_API_FAILED')).mockResolvedValue(undefined);
  try {
    const worker = startTrialExpiryWorker();
    await jest.advanceTimersByTimeAsync(0);
    expect(cycle).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(FIVE_MINUTES - 1);
    expect(cycle).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(cycle).toHaveBeenCalledTimes(2);
    stopTrialExpiryWorker();
    await jest.advanceTimersByTimeAsync(FIVE_MINUTES);
    await worker;
    expect(cycle).toHaveBeenCalledTimes(2);
  } finally {
    stopTrialExpiryWorker();
    jest.useRealTimers();
    jest.restoreAllMocks();
  }
});
