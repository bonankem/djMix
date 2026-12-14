import type { Personality } from '../../types';
import type { TagMode } from './tagLogic';

/** One-tap transition effect recipes. "live" ones can also be fired by hand on the current mix. */
export type RecipeId = 'clean' | 'echoOut' | 'bassSwap' | 'festival' | 'smoothFade' | 'quickCut' | 'energyBuild';
export interface Recipe { id: RecipeId; label: string; blurb: string; live: boolean; planner?: Personality }
export const RECIPES: Recipe[] = [
  { id: 'clean', label: 'Clean transition', blurb: 'No added effects, just the beat-matched blend', live: false },
  { id: 'echoOut', label: 'Echo out', blurb: 'Outgoing track trails off in echoes', live: true },
  { id: 'bassSwap', label: 'Bass swap', blurb: 'Bass of the old track cut as the new bass lands', live: true },
  { id: 'festival', label: 'Festival transition', blurb: 'Riser, filter sweep and an impact on the new track', live: true },
  { id: 'smoothFade', label: 'Smooth fade', blurb: 'Long, gentle blend (sets the mix length to Smooth)', live: false, planner: 'smooth' },
  { id: 'quickCut', label: 'Quick cut', blurb: 'Short punchy swap (sets the mix length to Punchy)', live: false, planner: 'energetic' },
  { id: 'energyBuild', label: 'Energy build', blurb: 'Rising filter and stutter into the drop of the next track', live: true },
];
export const recipeOf = (id: RecipeId): Recipe => RECIPES.find((r) => r.id === id) ?? RECIPES[0];

export type StyleId = 'smooth' | 'club' | 'festival' | 'radio' | 'chill';
export interface MixStyle {
  id: StyleId; label: string; blurb: string;
  planner: Personality;
  recipe: RecipeId;
  /** drums fade in over the overlap and out after it */
  drums: { onTransition: boolean; preset: string; level: number };
  tags: { enabled: boolean; modes: TagMode[]; every: number };
  /** 0..1 effect strength */
  intensity: number;
}
export const STYLES: MixStyle[] = [
  { id: 'smooth', label: 'Smooth', blurb: 'Long blends, no extras. Background-friendly.', planner: 'smooth', recipe: 'clean',
    drums: { onTransition: false, preset: 'four', level: 0 }, tags: { enabled: false, modes: [], every: 99 }, intensity: 0.3 },
  { id: 'club', label: 'Club', blurb: 'Phrase-length mixes with a light house groove over each blend.', planner: 'balanced', recipe: 'bassSwap',
    drums: { onTransition: true, preset: 'house', level: 0.5 }, tags: { enabled: true, modes: ['start', 'before'], every: 6 }, intensity: 0.5 },
  { id: 'festival', label: 'Festival', blurb: 'Short, loud transitions with risers, impacts and tags.', planner: 'energetic', recipe: 'festival',
    drums: { onTransition: true, preset: 'four', level: 0.7 }, tags: { enabled: true, modes: ['start', 'before', 'energy'], every: 3 }, intensity: 0.8 },
  { id: 'radio', label: 'Radio', blurb: 'Natural mixes, frequent DJ tags over instrumental parts.', planner: 'balanced', recipe: 'clean',
    drums: { onTransition: false, preset: 'four', level: 0 }, tags: { enabled: true, modes: ['start', 'before', 'instrumental'], every: 2 }, intensity: 0.4 },
  { id: 'chill', label: 'Chill', blurb: 'Very long blends with echo tails. No drums, no tags.', planner: 'smooth', recipe: 'echoOut',
    drums: { onTransition: false, preset: 'toms', level: 0 }, tags: { enabled: false, modes: [], every: 99 }, intensity: 0.35 },
];
export const styleOf = (id: StyleId): MixStyle => STYLES.find((s) => s.id === id) ?? STYLES[0];

/** The planner personality a recipe forces, otherwise the style's own. */
export function plannerFor(style: MixStyle, recipe: RecipeId | 'auto'): Personality {
  return (recipe !== 'auto' && recipeOf(recipe).planner) || style.planner;
}
