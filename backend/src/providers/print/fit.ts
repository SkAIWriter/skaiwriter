/**
 * CSS properties a stylesheet sets to have the printer do what CSS alone can't. Each is
 * registered so it is not inherited: only the box that declares it is acted on. The printer
 * measures the laid-out boxes and never reads the words, so each works in any language.
 */

/**
 * Shrink a box's type until its content fits, never below the given size, e.g.
 * `.run { height: 6.8in; font-size: 17pt; --fit-min: 14pt; }`. Sizes inside a fitted box
 * should be in em, so they shrink with it.
 */
export const FIT_PROPERTY = '--fit-min';

/**
 * `--split: paragraphs` on a fixed-height box: when its content is taller than the box, the
 * printer moves whole children (paragraphs, headings, pictures) into copies of the box placed
 * right after it, as many as needed, sharing them out evenly and never ending a copy with a
 * heading. Each copy has the box's own classes, so its height, centring and page break apply to
 * every page; copies after the first carry `data-continued`.
 */
export const SPLIT_PROPERTY = '--split';

/**
 * `--page-side: left` or `right`: the box starts a new page on that side. Chrome ignores
 * `break-before: left/right`, so the printer prints once, sees which page each such box starts
 * on, and puts a blank page (`div.blank-page`, on the named page `blank`) before any box on the
 * wrong side. Page 1 is a right-hand page.
 */
export const SIDE_PROPERTY = '--page-side';

/** The registrations, placed before any stylesheet that uses the properties. */
export const PRINT_PROPERTIES_CSS = [
  `@property ${FIT_PROPERTY} { syntax: '<length>'; inherits: false; initial-value: 0px; }`,
  `@property ${SPLIT_PROPERTY} { syntax: 'none | paragraphs'; inherits: false; initial-value: none; }`,
  `@property ${SIDE_PROPERTY} { syntax: 'none | left | right'; inherits: false; initial-value: none; }`,
].join('\n');
