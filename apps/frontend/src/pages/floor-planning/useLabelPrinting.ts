// Location label printing for every screen that offers it: Floor Planning and the Overview map.
import { AxiosError } from 'axios';
import { axiosInstance } from 'api/axiosConfig';
import { printViaQz } from 'utils/qzPrint';
import type { PrintSubmitResult } from '@lasyncro/floor-planning';
import { useBatchPrintBarcodes, usePrintBarcode } from './useZoneManagement';

// SHOP-REVIEW-BARCODE-PRINT-05: generate the label PDF, attempt optional QZ
// dispatch, and hand the label preview a discriminated outcome. The UI owns all
// browser-tab / download behaviour — this never calls window.open.
async function submitPrint(fetchBlob: () => Promise<Blob>): Promise<PrintSubmitResult> {
  let blob: Blob;
  try {
    blob = await fetchBlob();
  } catch (err) {
    const status = err instanceof AxiosError ? err.response?.status : undefined;
    if (status === 400 || status === 404) return { outcome: 'empty' };
    // The preview is out of date: nothing was generated, and the map is loading again.
    if (status === 409) return { outcome: 'stale' };
    // MI-D24 — server refused: a label cannot carry its full address on this format.
    if (status === 422) return { outcome: 'error', message: 'Some labels can’t show their full address on this format. Choose a format that fits.' };
    return { outcome: 'error', message: 'Could not generate the labels. Please try again.' };
  }
  const dispatch = await printViaQz(blob, 'location_label', axiosInstance);
  if (dispatch.status === 'dispatched') {
    return { outcome: 'dispatched', printerName: dispatch.printerName };
  }
  return { outcome: 'browser', blob, reason: dispatch.reason };
}

export function useLabelPrinting() {
  const one = usePrintBarcode();
  const oneInWindow = usePrintBarcode({ deliver: false });
  const batch = useBatchPrintBarcodes();
  return {
    printLocation: (locationCode: string) => one.mutateAsync(locationCode),
    printSingle: (locationCode: string) => submitPrint(() => oneInWindow.mutateAsync(locationCode)),
    printLocations: (locationCodes: string[], formatId: string) => submitPrint(() => batch.mutateAsync({ locationCodes, formatId })),
    checkFormats: async (locationCodes: string[]) => (await axiosInstance
      .post<{ formats: Record<string, string[]> }>('/api/v1/floor-planning/zones/print-compatibility', { locationCodes })).data.formats,
  };
}
