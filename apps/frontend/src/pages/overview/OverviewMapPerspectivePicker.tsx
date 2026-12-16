import { FilterChipGroup } from '@lasyncro/shared/ui';

export type OverviewMapPerspective = 'Needs attention' | 'Stock' | 'Operations' | 'Layout';
const options: {key: OverviewMapPerspective; label: string}[] = [
  {key: 'Needs attention', label: 'Needs attention'},
  {key: 'Stock', label: 'Stock'},
  {key: 'Operations', label: 'Operations'},
  {key: 'Layout', label: 'Layout'},
];
export function OverviewMapPerspectivePicker({active, onSelect}: {active: OverviewMapPerspective; onSelect: (next: OverviewMapPerspective) => void}) {
  return <FilterChipGroup label="Map perspective" options={options} active={active} onSelect={onSelect} />;
}
