// modules/shared/src/ui/FilterSortControls.tsx
//
// One-row Filter and Sort menus of a list, from the Suppliers purchase-order list
// (MAP-05 P6-C C5). The list owns the state, URL, paging and plan rules.
import { useState, type ComponentProps } from 'react';
import { Button, Divider, ListSubheader, Menu, MenuItem } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';

type Option = readonly [key: string, label: string];

export function FilterSortControls({ filterLabel, filterMenuLabel, filterText, groups, canClear, onClear, sorts, sort, onSort,
  variant, filterSx, sortSx, itemSx, headerSx, paperSx, dense }: {
  filterLabel?: string; filterMenuLabel: string; filterText: string;
  groups: { label: string; options: readonly Option[]; selected: readonly string[]; onPick: (key: string) => void }[];
  canClear: boolean; onClear: () => void;
  sorts: readonly Option[]; sort: string; onSort: (key: string) => void;
  variant?: ComponentProps<typeof Button>['variant'];
  filterSx?: SxProps<Theme>; sortSx?: SxProps<Theme>; itemSx?: SxProps<Theme>; headerSx?: SxProps<Theme>; paperSx?: SxProps<Theme>; dense?: boolean;
}) {
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button variant={variant} sx={filterSx} aria-label={filterLabel} aria-haspopup="menu" aria-expanded={filterAnchor !== null}
        onClick={(event) => setFilterAnchor(event.currentTarget)}>{filterText}</Button>
      <Button variant={variant} sx={sortSx} aria-haspopup="menu" aria-expanded={sortAnchor !== null}
        aria-label={`Sort: ${sorts.find(([key]) => key === sort)?.[1]}`} onClick={(event) => setSortAnchor(event.currentTarget)}>Sort</Button>
      <Menu anchorEl={filterAnchor} open={filterAnchor !== null} onClose={() => setFilterAnchor(null)}
        MenuListProps={{ dense, 'aria-label': filterMenuLabel }} slotProps={{ paper: { sx: paperSx } }}>
        {groups.flatMap((group) => [
          <ListSubheader key={group.label} sx={headerSx}>{group.label}</ListSubheader>,
          ...group.options.map(([key, label]) => (
            <MenuItem key={key} role="menuitemradio" aria-checked={group.selected.includes(key)} selected={group.selected.includes(key)}
              sx={itemSx} onClick={() => group.onPick(key)}>{label}</MenuItem>
          )),
        ])}
        <Divider />
        <MenuItem sx={itemSx} disabled={!canClear} onClick={() => { onClear(); setFilterAnchor(null); }}>Clear filters</MenuItem>
      </Menu>
      <Menu anchorEl={sortAnchor} open={sortAnchor !== null} onClose={() => setSortAnchor(null)}
        MenuListProps={{ dense, 'aria-label': 'Sort' }} slotProps={{ paper: { sx: paperSx } }}>
        {sorts.map(([key, label]) => (
          <MenuItem key={key} role="menuitemradio" aria-checked={sort === key} selected={sort === key} sx={itemSx}
            onClick={() => { onSort(key); setSortAnchor(null); }}>{label}</MenuItem>
        ))}
      </Menu>
    </>
  );
}
