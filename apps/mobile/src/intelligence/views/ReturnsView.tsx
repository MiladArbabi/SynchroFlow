// apps/mobile/src/intelligence/views/ReturnsView.tsx
import { styles } from '../styles';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Card } from '../../ui';
import { colors, font, spacing } from '../../theme';
import { ReturnCorrelation, SupplierReturns } from '../types';
import { returnRateColor, formatDate } from '../helpers';
import { ZoneError, StatRow, ReturnRateBar } from '../components';

function ReturnsView({ data, supplierTotals, loading, error, onRetry }: { data: ReturnCorrelation[]; supplierTotals: SupplierReturns[]; loading: boolean; error: string | null; onRetry: () => void }) {
  if (loading) return <ActivityIndicator color={colors.accent} style={{ marginTop: spacing.xl }} />;
  if (error) return <ZoneError message={error} onRetry={onRetry} />;

  // Rates only cover units that came back and whose supplier is known. Refunds are money: shown, never rated.
  const suppliers = supplierTotals.filter(s => s.supplier_id !== null)
    .map(s => ({ id: s.supplier_id, name: s.supplier_name ?? 'Supplier', returned: Number(s.units_returned), refunded: Number(s.units_refunded ?? 0), received: Number(s.units_received),
      rate: s.return_rate_pct === null ? null : Number(s.return_rate_pct) }));
  const supplierUnknown = supplierTotals.filter(s => s.supplier_id === null).reduce((sum, s) => sum + Number(s.units_returned), 0);
  const unknownRefunded = supplierTotals.filter(s => s.supplier_id === null).reduce((sum, s) => sum + Number(s.units_refunded ?? 0), 0);
  const totalReturned = suppliers.reduce((sum, s) => sum + s.returned, 0);
  const totalReceived = suppliers.reduce((sum, s) => sum + s.received, 0);
  const totalRefunded = suppliers.reduce((sum, s) => sum + s.refunded, 0);
  const overallRate = totalReceived > 0 && totalReturned > 0 ? (totalReturned / totalReceived) * 100 : null;
  const rated = data.filter(r => r.return_rate_pct !== null);
  const avgRate = rated.length > 0 ? rated.reduce((sum, r) => sum + Number(r.return_rate_pct), 0) / rated.length : 0;
  const suspect = rated.filter(r => Number(r.return_rate_pct) >= Math.max(15, avgRate * 1.5));

  if (data.length === 0) {
    return (
      <Card style={styles.allClearCard}>
        <Ionicons name="checkmark-circle-outline" size={32} color={colors.success} />
        <Text style={styles.allClearText}>No return data yet</Text>
      </Card>
    );
  }

  return (
    <>
      <Card style={styles.heroCard}>
        <Text style={styles.heroLabel}>Overall Return Rate</Text>
        {overallRate !== null ? (
          <>
            <Text style={[styles.heroValue, { color: returnRateColor(overallRate) }]}>{overallRate.toFixed(1)}%</Text>
            <Text style={styles.heroTarget}>{totalReturned} of {totalReceived} units received</Text>
            {overallRate >= 10 && (
              <View style={styles.heroAlertRow}>
                <Ionicons name="warning-outline" size={13} color={colors.error} />
                <Text style={styles.heroAlertText}>Above healthy threshold (10%)</Text>
              </View>
            )}
          </>
        ) : <Text style={styles.heroTarget}>No returned units with a known supplier yet</Text>}
      </Card>
      {overallRate !== null && (
        <Card>
          <Text style={styles.sectionTitle}>Return rate health</Text>
          <ReturnRateBar rate={overallRate} />
        </Card>
      )}
      {suppliers.length > 0 && (
        <Card>
          <StatRow label="Units returned" value={`${totalReturned} of ${totalReceived} received`} />
          <StatRow label="Units refunded" value={`${totalRefunded}`} />
        </Card>
      )}
      {suppliers.length > 0 && (
        <Card>
          <Text style={styles.sectionTitle}>By supplier</Text>
          {suppliers.map(s => (
            <View key={s.id} style={styles.poRow}>
              <View style={styles.poLeft}>
                <Text style={styles.poSupplier} numberOfLines={1}>{s.name}</Text>
                <Text style={styles.poDate}>{s.returned} of {s.received} returned · {s.refunded} refunded</Text>
              </View>
              <Text style={[styles.poCost, s.rate !== null && { color: returnRateColor(s.rate) }]}>{s.rate !== null ? `${s.rate.toFixed(1)}%` : '—'}</Text>
            </View>
          ))}
        </Card>
      )}
      {supplierUnknown + unknownRefunded > 0 && (
        <Card>
          <StatRow label="Supplier unknown" value={`${supplierUnknown} returned · ${unknownRefunded} refunded`} />
        </Card>
      )}
      {suspect.length > 0 && (
        <Card>
          <Text style={styles.sectionTitle}>⚠️ Suspect batches</Text>
          {suspect.map(row => (
            <View key={`${row.lasyncro_variant_id}-${row.receive_job_id ?? 'x'}`} style={styles.variantRow}>
              <View style={styles.variantTop}>
                <Text style={styles.variantTitle} numberOfLines={1}>{row.variant_title ?? row.sku ?? 'Unknown'}</Text>
                <Text style={[styles.skuMarginPct, { color: returnRateColor(Number(row.return_rate_pct)) }]}>
                  {Number(row.return_rate_pct).toFixed(1)}%
                </Text>
              </View>
              {row.supplier_name && (
                <Text style={styles.variantStat}>{row.supplier_name}{row.batch_received_at ? ` · ${formatDate(row.batch_received_at)}` : ''}</Text>
              )}
            </View>
          ))}
        </Card>
      )}
    </>
  );
}

export { ReturnsView };
