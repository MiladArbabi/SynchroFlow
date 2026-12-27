import { Routes, Route } from 'react-router-dom';
import ReturnsOverviewPage from './ReturnsOverviewPage';
import ReturnsItemsPage from './ReturnsItemsPage';
import ReturnsSuppliersPage from './ReturnsSuppliersPage';
import { CommercialGate } from '../../components/CommercialGate';


export default function ReturnsFT2Page() {
  // PLAN-ACCESS-01 B3: processing returns (returns.intake, every plan) owns the
  // subtree and the Items page, where the owner decides. The overview needs
  // returns.core (Core+). Supplier Ratings keeps its own returns.analysis
  // decision. A direct URL resolves the same decision as the nav click.
  return (
    <CommercialGate capabilityId="returns.intake" featureName="Returns">
      <Routes>
        <Route path="/" element={
          <CommercialGate capabilityId="returns.core" featureName="Returns overview">
            <ReturnsOverviewPage />
          </CommercialGate>
        } />
        <Route path="/items"     element={<ReturnsItemsPage />} />
        <Route path="/suppliers" element={<ReturnsSuppliersPage />} />
      </Routes>
    </CommercialGate>
  );
}
