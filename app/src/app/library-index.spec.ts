import type { RecipeDataFile } from './drive.service';
import { emptyRecipe } from './recipe';
import {
  buildEntries,
  countBy,
  filterEntries,
  parseInfoLine,
} from './library-index';

const data = (
  docId: string,
  over: Partial<RecipeDataFile> = {},
): RecipeDataFile => ({
  format: 'recipesave7/1',
  savedAt: '2026-12-01T10:00:00Z',
  docId,
  originalIds: ['photo-' + docId],
  types: ['Cakes'],
  labels: ['Christmas'],
  source: "Mom's box",
  recipe: {
    ...emptyRecipe(),
    title: 'Pound cake',
    ingredients: ['[Cake]', '2 cups buttermilk', '1 cup sugar'],
  },
  ...over,
});

describe('library-index', () => {
  it('reads the info line back', () => {
    expect(
      parseInfoLine(
        "Type: Cakes, Pastry · Labels: Christmas, Grandma · Source: Mom's box",
      ),
    ).toEqual({
      types: ['Cakes', 'Pastry'],
      labels: ['Christmas', 'Grandma'],
      source: "Mom's box",
    });
    expect(parseInfoLine(undefined)).toEqual({
      types: [],
      labels: [],
      source: '',
    });
  });

  it('lists Docs in type folders, using the Doc name and folder and the data file', () => {
    const folders = new Map([
      ['f-cakes', 'Cakes'],
      ['f-bread', 'Breads'],
    ]);
    const entries = buildEntries(
      [
        {
          id: 'd1',
          name: 'Grandma pound cake',
          parents: ['f-bread'],
          webViewLink: 'https://doc/d1',
        },
        { id: 'd2', name: 'Chili', parents: ['f-other'] },
        {
          id: 'd3',
          name: 'Rolls',
          parents: ['f-bread'],
          createdTime: '2026-11-01',
          description: 'Type: Breads · Labels: Easter',
        },
      ],
      folders,
      new Map([['d1', data('d1')]]),
    );
    expect(entries.map((e) => e.docId)).toEqual(['d1', 'd3']);
    expect(entries[0]).toMatchObject({
      title: 'Grandma pound cake',
      types: ['Breads', 'Cakes'],
      photoId: 'photo-d1',
    });
    expect(entries[0].ingredients).toEqual([
      '2 cups buttermilk',
      '1 cup sugar',
    ]);
    expect(entries[1]).toMatchObject({
      labels: ['Easter'],
      photoId: '',
      docUrl: 'https://docs.google.com/document/d/d3/edit',
    });
  });

  it('searches every word, filters by type and label, and sorts', () => {
    const folders = new Map([['f', 'Cakes']]);
    const entries = buildEntries(
      [
        { id: 'a', name: 'Apple cake', parents: ['f'] },
        { id: 'b', name: 'Banana cake', parents: ['f'] },
      ],
      folders,
      new Map([
        ['a', data('a', { savedAt: '2026-12-02' })],
        ['b', data('b', { labels: [] })],
      ]),
    );
    expect(
      filterEntries(entries, 'BUTTERMILK cake', '', '', 'newest').map(
        (e) => e.docId,
      ),
    ).toEqual(['a', 'b']);
    expect(
      filterEntries(entries, '', '', 'Christmas', 'title').map((e) => e.docId),
    ).toEqual(['a']);
    expect(filterEntries(entries, '', 'Breads', '', 'title')).toEqual([]);
    expect(countBy(entries, (e) => e.labels)).toEqual([
      { name: 'Christmas', count: 1 },
    ]);
  });
});
