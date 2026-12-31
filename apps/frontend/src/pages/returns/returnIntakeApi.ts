// L1.3 FS-D35 — Return intake transports, shared verbatim by the Warehouse
// return session and the persistent Free Scan execution host.
import { axiosInstance } from 'api/axiosConfig';

/** A refused intake says why; without this the screen would show only the status code. */
async function send(request: Promise<unknown>) {
  try {
    await request;
  } catch (err: any) {
    const reason = err?.response?.data?.error;
    if (typeof reason === 'string') err.message = reason;
    throw err;
  }
}

export async function fetchReturnJob(returnJobId: string) {
  const { data } = await axiosInstance.get(`/api/v1/modules/returns/jobs/${returnJobId}`);
  return data.data;
}

export async function addReturnLine(returnJobId: string, input: { scannedValue: string; quantityReceived: number; itemCondition: string; conditionNotes?: string }) {
  await send(axiosInstance.post(`/api/v1/modules/returns/jobs/${returnJobId}/lines`, {
    scanned_value: input.scannedValue,
    quantity_received: input.quantityReceived,
    item_condition: input.itemCondition,
    condition_notes: input.conditionNotes,
  }));
}

export async function processReturnLine(returnJobId: string, input: { lineId: string; itemCondition: string; quantityReceived: number; conditionNotes?: string }) {
  await send(axiosInstance.patch(`/api/v1/modules/returns/jobs/${returnJobId}/lines/${input.lineId}`, {
    item_condition: input.itemCondition,
    quantity_received: input.quantityReceived,
    condition_notes: input.conditionNotes,
  }));
}

export async function completeReturnJob(returnJobId: string, input: { returnReason?: string; returnNotes?: string }) {
  await axiosInstance.post(`/api/v1/modules/returns/jobs/${returnJobId}/complete`, {
    return_reason: input.returnReason,
    return_notes: input.returnNotes,
  });
}
