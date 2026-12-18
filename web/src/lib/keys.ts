/**
 * Which element a keyboard event belongs to, and whether the studio should act on it.
 *
 * This logic used to be three `instanceof` tests written inline in `App.tsx`, and it produced two real traps
 * (audit A-01/A-02):
 *
 *   - `e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement` named exactly two
 *     elements. A `<select>` was neither, so typing the first letter of an option — which is how you use a
 *     `<select>` — also zoomed the canvas (`0`, `1`, `+`, `-`), toggled rulers (`Shift+R`) or annotations (`A`);
 *   - Tab cycles sibling layers, and it ran whenever focus was anywhere that was not a button, an anchor or a
 *     contenteditable. Focus on the document (the state a keyboard user starts in, having never touched the
 *     mouse) therefore meant every Tab pressed `preventDefault()` and moved the *selection* instead of the
 *     focus. A keyboard-only visitor could not reach a single control in the studio.
 *
 * Both classes come from asking "what *type* is this object" instead of "what does this element do". So the
 * tests here walk the DOM with `closest()` and match tags, roles and attributes. That is deliberately
 * realm-agnostic as well: `instanceof HTMLInputElement` is false for an element from another window (an iframe,
 * a jsdom document, the React test renderer), and a security/a11y check that silently returns false in a
 * non-default realm is a check that passes when it is being tested.
 */

const FORM_TAGS = 'input, textarea, select';
/** Roles whose keyboard behaviour belongs to the widget, not to the app. */
const CONTROL_ROLES =
  'button, link, checkbox, radio, switch, slider, combobox, listbox, option, menu, menuitem, menuitemcheckbox, menuitemradio, tab, textbox, searchbox, spinbutton, treeitem, gridcell';

/** The nearest element for an event target, without assuming which realm produced it. */
export function eventElement(target: EventTarget | null): Element | null {
  const el = target as Element | null;
  if (!el || typeof el !== 'object') return null;
  // Document and window are valid event targets for a keydown on the page itself.
  if (typeof (el as unknown as { closest?: unknown }).closest !== 'function') return null;
  return el;
}

function closestOf(target: EventTarget | null, selector: string): Element | null {
  const el = eventElement(target);
  return el ? el.closest(selector) : null;
}

/**
 * A field where the user is typing or choosing. `select` belongs here even though nothing is typed into it:
 * letters jump between options, so a shortcut that also fires on `a` or `0` changes a control the user was
 * already using.
 */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (closestOf(target, FORM_TAGS)) return true;
  const editable = closestOf(target, '[contenteditable]');
  return Boolean(editable && (editable as HTMLElement).getAttribute('contenteditable') !== 'false');
}

/** `[role="button"], [role="combobox"], …` — assembled once, rather than interpolated at call time. */
const CONTROL_SELECTOR = CONTROL_ROLES.split(', ')
  .map(role => `[role="${role}"]`)
  .join(', ');

/** Anything with its own keyboard contract: a form control, a link, a button, or a widget role. */
export function isControlTarget(target: EventTarget | null): boolean {
  if (isTextEntryTarget(target)) return true;
  return Boolean(closestOf(target, `a[href], button, ${CONTROL_SELECTOR}`));
}

/**
 * Whether the canvas holds the focus. Layer navigation (Tab / Shift+Tab / Enter) is only allowed inside it, so
 * that a keyboard user can always walk past the canvas with Tab instead of having the key swallowed by it.
 */
export function isCanvasFocused(target: EventTarget | null): boolean {
  return Boolean(closestOf(target, '[data-canvas-focus-root]'));
}

/** The off switch A-01 asks for: canvas key handling that a user can decline. */
export const KEYBOARD_NAV_KEY = 'devready-studio-keyboard-nav-v1';

export function readKeyboardNav(): boolean {
  try {
    // Default on. This is the studio's documented muscle memory, and the setting exists so that it can be
    // turned off, not so that it can be lost.
    return localStorage.getItem(KEYBOARD_NAV_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeKeyboardNav(enabled: boolean): void {
  try {
    localStorage.setItem(KEYBOARD_NAV_KEY, enabled ? '1' : '0');
  } catch {
    // Preference refused by storage; the in-memory value for this session still applies.
  }
}
