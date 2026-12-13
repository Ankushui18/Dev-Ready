/**
 * Figma's text decorations, in the one order every renderer must agree on.
 *
 * Figma records `textDecoration` per run and it can be both underlined and struck through — a sale price is
 * exactly that: `₹1,499` struck, and a link underlined. The fact never survived the bridge, so the web shipped
 * plain text and the developer had to notice it by eye. One helper because CSS wants `underline line-through`
 * in a single declaration, Tailwind wants two utilities (and composing them silently loses one), and React
 * Native wants its own combined string — three spellings of the same two facts.
 */
export type TextDecoration = 'UNDERLINE' | 'LINE_THROUGH';

/** `null` means "no decoration", which is different from "the deck never told us" (older plugins). */
export function decorationValue(decoration?: TextDecoration[]): string | null {
  if (!Array.isArray(decoration) || !decoration.length) return null;
  const underline = decoration.includes('UNDERLINE');
  const through = decoration.includes('LINE_THROUGH');
  if (underline && through) return 'underline line-through';
  if (underline) return 'underline';
  if (through) return 'line-through';
  return null;
}

/** The Tailwind classes. Both at once needs an arbitrary property, or the second utility wins by source order. */
export function decorationUtilities(decoration?: TextDecoration[]): string[] {
  const value = decorationValue(decoration);
  if (!value) return [];
  if (value === 'underline line-through') return ['[text-decoration-line:underline_line-through]'];
  return [value === 'underline' ? 'underline' : 'line-through'];
}
