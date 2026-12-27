/** The server's sentence when a member without a seat may not start new work; null for any other error. */
export function seatRefusalMessage(error: unknown): string | null {
  const data = (error as { response?: { data?: { code?: unknown; message?: unknown } } } | null)?.response?.data;
  return data?.code === 'WORK_SEAT_REQUIRED' && typeof data.message === 'string' ? data.message : null;
}
