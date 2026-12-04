import { normalizeRecipe } from './recipe';

describe('normalizeRecipe', () => {
  it('fills missing fields and trims lists', () => {
    const r = normalizeRecipe({ title: ' Pound Cake ', ingredients: [' 1 cup butter ', '', 7], handwritten: true }, []);
    expect(r.title).toBe('Pound Cake');
    expect(r.ingredients).toEqual(['1 cup butter', '7']);
    expect(r.instructions).toEqual([]);
    expect(r.notes).toBe('');
    expect(r.handwritten).toBe(true);
  });

  it('keeps only suggested types from the user list, in the list spelling', () => {
    const r = normalizeRecipe({ suggestedTypes: ['cakes', 'Bundt', 'Cakes', 'Pastry'] }, ['Cakes', 'Pastry']);
    expect(r.suggestedTypes).toEqual(['Cakes', 'Pastry']);
  });

  it('survives junk', () => {
    expect(normalizeRecipe(null, ['Cakes']).title).toBe('');
    expect(normalizeRecipe('nope', ['Cakes']).ingredients).toEqual([]);
  });
});
