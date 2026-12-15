import { oklch } from '../core/color.js';
import type { ChromaticPalette, OklchColor, PrimitivePalette, VariantDefinition } from '../core/types.js';
import { darkVariant } from './dark.js';
import { FAMILY_SPECS, type FamilySpec } from './family-specs.js';
import { lightVariant } from './light.js';

// APCA Lc >= 60 floor for dark-surface accent text across lower-luminance hues (yellow/green/magenta).
const DARK_ACCENT_MIN_LIGHTNESS = 0.805;
// APCA Lc >= 65 / WCAG AA floor for dark-mode secondary UI copy over matte glass surfaces.
const DARK_FG_SECONDARY_LIGHTNESS = 0.856;
// White-on-accent approve button surface bounds achieving >= 4.5:1 WCAG AA across all family hues.
const DARK_APPROVE_BTN_LIGHTNESS = 0.495;
const DARK_APPROVE_BTN_CHROMA = 0.132;
const LIGHT_APPROVE_BTN_LIGHTNESS = 0.448;
const LIGHT_APPROVE_BTN_CHROMA = 0.138;

function rehueColor(c: OklchColor, h: number): OklchColor {
  return c.alpha === undefined ? oklch(c.l, c.c, h) : oklch(c.l, c.c, h, c.alpha);
}

function buildDarkPalette(spec: FamilySpec): PrimitivePalette {
  const base = darkVariant.palette;
  const h = spec.neutralHue;
  const chromatic: Record<keyof ChromaticPalette, ChromaticPalette[keyof ChromaticPalette]> = {
    ...base.chromatic,
  };
  const baseGrade = base.chromatic[spec.accentRole];
  chromatic[spec.accentRole] = {
    default: oklch(Math.max(baseGrade.default.l, DARK_ACCENT_MIN_LIGHTNESS), baseGrade.default.c, spec.accentHue),
    bright: rehueColor(baseGrade.bright, spec.accentHue),
    tint: rehueColor(baseGrade.tint, spec.accentHue),
  };

  return {
    neutral: {
      bgDeep: rehueColor(base.neutral.bgDeep, h),
      bgShell: rehueColor(base.neutral.bgShell, h),
      bgCanvas: rehueColor(base.neutral.bgCanvas, h),
      bgSurface: rehueColor(base.neutral.bgSurface, h),
      bgElevated: rehueColor(base.neutral.bgElevated, h),
      bgOverlay: rehueColor(base.neutral.bgOverlay, h),
      bgHover: rehueColor(base.neutral.bgHover, h),
      borderSubtle: rehueColor(base.neutral.borderSubtle, h),
      borderStrong: rehueColor(base.neutral.borderStrong, h),
      fgMuted: rehueColor(base.neutral.fgMuted, h),
      fgSecondary: oklch(DARK_FG_SECONDARY_LIGHTNESS, base.neutral.fgSecondary.c, h),
      fgPrimary: rehueColor(base.neutral.fgPrimary, h),
      fgInverse: rehueColor(base.neutral.fgInverse, h),
    },
    chromatic,
    solidColors: {
      ...base.solidColors,
      approveBtnBg: oklch(DARK_APPROVE_BTN_LIGHTNESS, DARK_APPROVE_BTN_CHROMA, spec.accentHue),
    },
    glass: {
      ...base.glass,
      shadowCard: {
        ...base.glass.shadowCard,
        color: rehueColor(base.glass.shadowCard.color, h),
      },
      shadowPopover: {
        ...base.glass.shadowPopover,
        color: rehueColor(base.glass.shadowPopover.color, h),
      },
    },
    alphas: base.alphas,
  };
}

function buildLightPalette(spec: FamilySpec): PrimitivePalette {
  const base = lightVariant.palette;
  const h = spec.neutralHue;
  const chromatic: Record<keyof ChromaticPalette, ChromaticPalette[keyof ChromaticPalette]> = {
    ...base.chromatic,
  };
  const baseGrade = base.chromatic[spec.accentRole];
  chromatic[spec.accentRole] = {
    default: rehueColor(baseGrade.default, spec.accentHue),
    bright: rehueColor(baseGrade.bright, spec.accentHue),
    tint: rehueColor(baseGrade.tint, spec.accentHue),
  };

  return {
    neutral: {
      bgDeep: rehueColor(base.neutral.bgDeep, h),
      bgShell: rehueColor(base.neutral.bgShell, h),
      bgCanvas: rehueColor(base.neutral.bgCanvas, h),
      bgSurface: rehueColor(base.neutral.bgSurface, h),
      bgElevated: rehueColor(base.neutral.bgElevated, h),
      bgOverlay: rehueColor(base.neutral.bgOverlay, h),
      bgHover: rehueColor(base.neutral.bgHover, h),
      borderSubtle: rehueColor(base.neutral.borderSubtle, h),
      borderStrong: rehueColor(base.neutral.borderStrong, h),
      fgMuted: rehueColor(base.neutral.fgMuted, h),
      fgSecondary: rehueColor(base.neutral.fgSecondary, h),
      fgPrimary: rehueColor(base.neutral.fgPrimary, h),
      fgInverse: rehueColor(base.neutral.fgInverse, h),
    },
    chromatic,
    solidColors: {
      ...base.solidColors,
      approveBtnBg: oklch(LIGHT_APPROVE_BTN_LIGHTNESS, LIGHT_APPROVE_BTN_CHROMA, spec.accentHue),
    },
    glass: {
      ...base.glass,
      rimTop: rehueColor(base.glass.rimTop, h),
      rimBorder: rehueColor(base.glass.rimBorder, h),
      shadowCard: {
        ...base.glass.shadowCard,
        color: rehueColor(base.glass.shadowCard.color, h),
      },
      shadowPopover: {
        ...base.glass.shadowPopover,
        color: rehueColor(base.glass.shadowPopover.color, h),
      },
    },
    alphas: base.alphas,
  };
}

export const AURORA_VARIANTS: readonly VariantDefinition[] = FAMILY_SPECS.flatMap((spec) => [
  {
    id: spec.darkId,
    family: spec.family,
    familyName: spec.familyName,
    nameZh: spec.darkNameZh,
    displayName: spec.darkName,
    description: spec.darkDesc,
    mode: 'dark' as const,
    accentRole: spec.accentRole,
    inlineCodeRole: spec.inlineCodeRole,
    iconSvg: spec.iconSvg,
    aurora: spec.darkAurora,
    palette: buildDarkPalette(spec),
  },
  {
    id: spec.lightId,
    family: spec.family,
    familyName: spec.familyName,
    nameZh: spec.lightNameZh,
    displayName: spec.lightName,
    description: spec.lightDesc,
    mode: 'light' as const,
    accentRole: spec.accentRole,
    inlineCodeRole: spec.inlineCodeRole,
    iconSvg: spec.iconSvg,
    aurora: spec.lightAurora,
    palette: buildLightPalette(spec),
  },
]);
