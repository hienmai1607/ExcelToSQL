import {lazy, Suspense, type ComponentType} from 'react';

/** Loads a component's code on first render. Each instance has its own invisible Suspense boundary,
 * so the screen around it keeps its state and layout while the code downloads. */
export function lazyComponent<P extends object>(load: () => Promise<ComponentType<P>>) {
  const Loaded = lazy(() => load().then(component => ({default: component})));
  return function LazyComponent(props: P) {
    return (
      <Suspense fallback={null}>
        <Loaded {...props} />
      </Suspense>
    );
  };
}
