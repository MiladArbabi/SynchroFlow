// MAP-05 P6-C C4: Cmd/Ctrl+Shift+B, mounted inside the Free Scan owner so scanning can suspend it.
import { useGlobalSearchSuspended } from '../../components/OpsConsole/GlobalSearch';
import { useShellShortcut } from '../../utils/shellShortcuts';

export function SidenavShortcut({ onToggle, drawerId }: { onToggle: () => void; drawerId: string }) {
  useShellShortcut('b', onToggle, useGlobalSearchSuspended(), drawerId);
  return null;
}
