// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { PaletteColor } from "@mui/material/styles";
import type {} from "@mui/x-data-grid/themeAugmentation";
import type {} from "@mui/x-date-pickers/themeAugmentation";
import type {} from "@mui/lab/themeAugmentation";

declare module "@mui/material/styles" {
  interface Theme {
    functions: {
      linearGradient: (main: string, state: string) => string;
    };
  }

  interface PaletteColor {
    main: string;
    state?: string; // Add state property
  }

  interface Palette {
    gradients?: {
      [key: string]: PaletteColor;
      dark?: PaletteColor;
    };
    transparent?: PaletteColor;
    white?: PaletteColor;
  }
}

declare module "@mui/material/styles" {
  // @mui/x-tree-view is not installed; this types the one existing override.
  interface Components {
    MuiTreeItem?: { styleOverrides?: { label?: { marginTop?: number; marginBottom?: number } } };
  }
}

declare module "@mui/material/Chip" {
  // The `light` variant is defined in themes/overrides/Chip.tsx.
  interface ChipPropsVariantOverrides {
    light: true;
  }
}
