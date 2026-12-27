// INV-04B: the retired Intelligence, Replenishment and Sourcing addresses.
// Saved links keep working; unknown parameters and the hash are kept.
import { Navigate, useLocation } from 'react-router-dom';
import { CommercialGate } from '../components/CommercialGate';
import { useCommercialAccess } from '../runtime/commercialContext';

export type RetiredScreen = 'intelligence' | 'replenishment' | 'sourcing';

export function legacyStockAddress(screen: RetiredScreen, search: string, canForecast: boolean): string {
  const params = new URLSearchParams(search);
  if (screen === 'replenishment') {
    params.set('view', canForecast ? 'reorder' : 'low');
    if (!canForecast && params.get('filter') === 'critical') params.delete('filter');
  }
  if (screen === 'sourcing') {
    const variantId = params.get('variantId');
    params.delete('variantId');
    if (variantId) params.set('variant', variantId);
    else params.set('view', 'needs');
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

function Redirect({ screen }: { screen: RetiredScreen }) {
  const { search, hash } = useLocation();
  const canForecast = useCommercialAccess().decide('demand.forecasting').allowed;
  return <Navigate to={{ pathname: '/inventory', search: legacyStockAddress(screen, search, canForecast), hash }} replace />;
}

/** The gate only waits until the plan is known: every plan has Stock. */
export function LegacyStockRedirect({ screen }: { screen: RetiredScreen }) {
  return <CommercialGate capabilityId="inventory.core"><Redirect screen={screen} /></CommercialGate>;
}
