import { isProblemBinQuarantineEnabled } from 'api-src/services/inventory/problemBinQuarantine.service';

const FLAG = 'PROBLEM_BIN_QUARANTINE_ENABLED';

describe('Problem Bin quarantine server gate', () => {
  it.each([undefined, '', 'false', 'TRUE', '1'])('is disabled for %s', value => {
    expect(isProblemBinQuarantineEnabled(value === undefined ? {} : { [FLAG]: value })).toBe(false);
  });
  it('retired route remains disabled even when the historical variable is true', () => {
    expect(isProblemBinQuarantineEnabled()).toBe(false);
  });
  it('the retired S2 flag does not enable anything', () => {
    expect(isProblemBinQuarantineEnabled({ STOW_QUARANTINE_ENABLED: 'true' })).toBe(false);
  });
});
