import { act, render } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';
import { createStore, shallowEqual, useStoreSelector } from '../src/vault/store';
import { mapWithConcurrency } from '../src/utils/async';

type State = { locked: boolean; message: string | null; list: number[] };

describe('store selectors', () => {
  it('re-renders a subscriber only when its slice changes', () => {
    const store = createStore<State>({ locked: false, message: null, list: [] });
    let renders = 0;
    const Locked = () => {
      renders += 1;
      const locked = useStoreSelector(store, (s) => s.locked);
      return <Text>{locked ? 'locked' : 'open'}</Text>;
    };
    const screen = render(<Locked />);
    expect(renders).toBe(1);

    act(() => store.setState({ ...store.getState(), message: 'Copied' }));
    act(() => store.setState({ ...store.getState(), list: [1] }));
    expect(renders).toBe(1);

    act(() => store.setState({ ...store.getState(), locked: true }));
    expect(renders).toBe(2);
    expect(screen.getByText('locked')).toBeTruthy();
  });

  it('keeps a derived object stable with shallowEqual', () => {
    const store = createStore<State>({ locked: false, message: null, list: [] });
    const seen: object[] = [];
    const Pair = () => {
      const pair = useStoreSelector(store, (s) => ({ locked: s.locked, message: s.message }), shallowEqual);
      seen.push(pair);
      return null;
    };
    render(<Pair />);
    act(() => store.setState({ ...store.getState(), list: [2] }));
    expect(seen).toHaveLength(1);
    act(() => store.setState({ ...store.getState(), message: 'hi' }));
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ locked: false, message: 'hi' });
  });

  it('shallowEqual compares one level deep', () => {
    expect(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'x' })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(shallowEqual({ a: [1] }, { a: [1] })).toBe(false);
    expect(shallowEqual([1, 2], [1, 2])).toBe(true);
    expect(shallowEqual(null, null)).toBe(true);
  });
});

describe('mapWithConcurrency', () => {
  it('keeps input order and never exceeds the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const result = await mapWithConcurrency([5, 1, 4, 2, 3, 0], 2, async (value) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, value));
      inFlight -= 1;
      return value * 10;
    });
    expect(result).toEqual([50, 10, 40, 20, 30, 0]);
    expect(peak).toBe(2);
  });

  it('handles an empty list', async () => {
    expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([]);
  });
});
