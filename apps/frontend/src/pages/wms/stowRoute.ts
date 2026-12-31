/** Where stow work is done. One task opens itself, several open the list. */
export const stowRoute = (stowTaskId?: string | null): string =>
  stowTaskId ? `/warehouse/operations?warehouseFocus=stow&stowTaskId=${encodeURIComponent(stowTaskId)}` : '/warehouse/operations';
