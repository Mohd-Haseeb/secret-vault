import { chunk, resolveLayout } from '../src/layout/responsive';

describe('resolveLayout', () => {
  it('uses a single-column phone layout below 600dp', () => {
    const layout = resolveLayout(411);
    expect(layout.sizeClass).toBe('compact');
    expect(layout.isWide).toBe(false);
    expect(layout.isExpanded).toBe(false);
    expect(layout.entryColumns).toBe(1);
  });

  it('uses a two-column grid for medium windows', () => {
    const layout = resolveLayout(700);
    expect(layout.sizeClass).toBe('medium');
    expect(layout.isWide).toBe(true);
    expect(layout.isExpanded).toBe(false);
    expect(layout.entryColumns).toBe(2);
  });

  it('uses the sidebar layout for desktop-sized windows', () => {
    expect(resolveLayout(840).isExpanded).toBe(true);
    expect(resolveLayout(1024).entryColumns).toBe(2);
    expect(resolveLayout(1920).entryColumns).toBe(3);
  });
});

describe('chunk', () => {
  it('splits items into rows of the given size', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('treats invalid column counts as one column', () => {
    expect(chunk([1, 2], 0)).toEqual([[1], [2]]);
  });
});
