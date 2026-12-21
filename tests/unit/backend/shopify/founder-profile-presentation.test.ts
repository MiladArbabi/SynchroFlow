import axios from 'axios';
import { acquireShopifyOnlineIdentity } from 'api-src/services/shopify/shopifyFounderAuthentication.service';

jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn() } }));
// Persistence isolation: this unit test exercises identity acquisition and
// presentation only. Mock the database-bound modules so importing the service
// never constructs a backend-core pool (which fails closed on non-disposable DBs).
jest.mock('@lasyncro/backend-core/db.js', () => ({
  __esModule: true,
  default: {},
  setTenantContext: jest.fn(),
  systemTransaction: jest.fn(),
}));
jest.mock('api-src/services/shopify/shopifyPostErasureReinstall.service', () => ({
  __esModule: true,
  claimPostErasureOwnership: jest.fn(),
}));

it('GH-1381 retains verified associated-user display values at the acquisition boundary', async () => {
  (axios.post as jest.Mock).mockResolvedValue({ data: {
    expires_in: 300,
    associated_user: {
      id: 17, account_owner: true, collaborator: false, email_verified: true,
      first_name: 'Sample', last_name: 'Merchant', email: 'merchant@example.test',
    },
  } });
  const identity = await acquireShopifyOnlineIdentity('sample.myshopify.com', 'test-code');
  const projected = JSON.stringify(identity.user);
  expect(projected).toContain('Sample');
  expect(projected).toContain('Merchant');
  expect(projected).toContain('merchant@example.test');
  expect(identity.user.emailVerified).toBe(true);
});
