/** A recipe as Gemini reads it from a card or page, and as the review screen edits it. */
export interface Recipe {
  title: string;
  yield: string;
  prepTime: string;
  cookTime: string;
  totalTime: string;
  ovenTemperature: string;
  /** One per line, exactly as written. A sub-heading is a line in square brackets: "[Frosting]". */
  ingredients: string[];
  /** One step per line, in order. Sub-headings in square brackets, as for ingredients. */
  instructions: string[];
  notes: string;
  source: string;
  suggestedTypes: string[];
  uncertainWords: string[];
  handwritten: boolean;
}

/** What the user approves on the review screen: the recipe plus where and how to file it. */
export interface RecipeToSave {
  recipe: Recipe;
  /** First type holds the Doc; each extra type gets a Drive shortcut to it. */
  types: string[];
  labels: string[];
  /** The batch name, e.g. "Mom's recipe box". Also added as a label. */
  source: string;
  /** Card front and back, or book pages, in reading order. */
  photos: Blob[];
}

export function emptyRecipe(): Recipe {
  return {
    title: '',
    yield: '',
    prepTime: '',
    cookTime: '',
    totalTime: '',
    ovenTemperature: '',
    ingredients: [],
    instructions: [],
    notes: '',
    source: '',
    suggestedTypes: [],
    uncertainWords: [],
    handwritten: false,
  };
}
