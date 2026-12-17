/**
 * Named brand colour constants for places where CSS variables cannot be used
 * (QR codes, global error page outside the normal layout).
 * Prefer CSS / Tailwind tokens everywhere else.
 */

/** QR modules — must stay pure black on white for reliable scanning. */
export const QR_DARK = "#000000";
export const QR_LIGHT = "#FFFFFF";

/** Global error page (no Tailwind / CSS variables available). */
export const GLOBAL_ERROR_BG = "#F7FBFD";
export const GLOBAL_ERROR_TEXT = "#1E3B5D";
export const GLOBAL_ERROR_TEXT_SECONDARY = "#4A6572";
export const GLOBAL_ERROR_BORDER = "#D0E4EA";
export const GLOBAL_ERROR_BUTTON_BG = "#1E3B5D";
export const GLOBAL_ERROR_BUTTON_TEXT = "#FFFFFF";
