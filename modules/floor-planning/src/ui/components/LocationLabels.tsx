// modules/floor-planning/src/ui/components/LocationLabels.tsx
//
// The formats a location label can be printed on.
import type { LabelFormat } from './PrintPreviewPanel.js';

// SHOP-REV-01m cycle 2: moved out of PrintPreviewPanel so callers supply
// their own list. Must match SHEET_FORMATS in warehouseLabelPdf.service.ts.
export const LOCATION_LABEL_FORMATS: LabelFormat[] = [
  { id: 'avery-5160', label: 'Avery 5160 · 24/sheet',  labelsPerSheet: 24, columns: 3, labelWidthMm: 66,  labelHeightMm: 25,  paperSize: 'A4'  },
  { id: 'avery-5163', label: 'Avery 5163 · 10/sheet · large', labelsPerSheet: 10, columns: 2, labelWidthMm: 101, labelHeightMm: 51,  paperSize: 'A4'  },
  { id: 'zebra-4x6',  label: 'Zebra 4×6 thermal',      labelsPerSheet: 1,  columns: 1, labelWidthMm: 101, labelHeightMm: 152, paperSize: '4x6' },
  { id: 'dymo-1x2',   label: 'Dymo 1×2.125',           labelsPerSheet: 1,  columns: 1, labelWidthMm: 25,  labelHeightMm: 54,  paperSize: '1x2' },
];

/**
 * The label of one location, as its own print action makes it. Offered for the selected location only, and first. The size
 * matches warehouseLabelPdf.service.ts.
 */
export const SINGLE_LABEL: LabelFormat = { id: 'single', label: 'Single label · 4×2 in', labelsPerSheet: 1, columns: 1, labelWidthMm: 101.6, labelHeightMm: 50.8, paperSize: 'thermal' };
/** An aisle prints as a placard that also lists its locations. */
export const AISLE_PLACARD: LabelFormat = { ...SINGLE_LABEL, label: 'Aisle placard · A4', labelWidthMm: 210, labelHeightMm: 297, paperSize: 'A4' };
