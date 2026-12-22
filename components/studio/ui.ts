/**
 * Shared class strings for the control-room look. The materials themselves (faceplates, keycaps,
 * pads, lamps, readouts) are component classes in `app/globals.css`.
 */

export const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-maroon-light focus-visible:ring-offset-1";

/** Molded key; pair with `keycap-oxblood` for the primary one. */
export const KEY = `keycap disabled:pointer-events-none disabled:opacity-45 ${FOCUS}`;

/** Paper label strip you can type on. */
export const FIELD = `rounded-[4px] border border-ink/45 bg-[#fffaf0] text-ink shadow-[inset_0_2px_3px_rgba(46,28,18,0.22)] placeholder:text-ink-soft/75 focus:border-maroon disabled:opacity-45 ${FOCUS}`;

/** Engraved control name. */
export const LABEL = "text-[10px] font-medium uppercase tracking-[0.12em] text-ink-soft";

/** Serif module title. */
export const TITLE = "font-serif text-[22px] leading-none";
