/**
 * Art the game must not draw, from `art-ignore.json`.
 *
 * The manifests and the files they name are the asset pipeline's output and
 * stay exactly as delivered: this is the one place that decides whether the
 * game puts a piece of that art on screen. Taking something off the climb is
 * therefore an edit to one JSON file, not a change to a manifest, and never a
 * deletion from `assets/raw`.
 *
 * It is compiled in rather than fetched, because a list that arrives over the
 * network arrives *after* the first band's props have been decoded, and a prop
 * that flashes on screen for a frame before the list lands is worse than no
 * list at all.
 *
 * `allProps` is the blanket switch, and `props` names individual sources for
 * when it is off. A prop's source is the `src` in its band manifest; the
 * placeholder renderer's stand-ins are `placeholder-0` and `placeholder-1`.
 */
import shipped from "./art-ignore.json";

export interface ArtIgnore {
  /** Draw no props at all, whatever any manifest declares. */
  readonly allProps: boolean;
  /** Individual prop sources to skip, by their manifest `src`. */
  readonly props: readonly string[];
}

export const ART_IGNORE: ArtIgnore = shipped;

/** The rule, against any set of them, so both branches are testable. */
export const ignoresProp = (rules: ArtIgnore, src: string): boolean =>
  rules.allProps || rules.props.includes(src);

/**
 * Whether a prop is ignored, by the shipped list. Asked before the prop is
 * fetched, so ignored art costs no request, no decode and no memory.
 */
export const propIgnored = (src: string): boolean => ignoresProp(ART_IGNORE, src);
