export interface LifecycleScope {
  isAlive(): boolean;
  token(): number;
  isCurrent(token: number): boolean;
  onDispose(fn: () => void): () => void;
  dispose(): void;
}

export function createLifecycleScope(parent?: LifecycleScope): LifecycleScope {
  let generation = 0;
  const callbacks = new Set<() => void>();
  const scope: LifecycleScope = {
    isAlive: () => generation === 0,
    token: () => generation,
    isCurrent: (token: number) => generation === 0 && token === generation,
    onDispose(fn: () => void): () => void {
      const run = () => fn();
      if (generation) run();
      else callbacks.add(run);
      return () => callbacks.delete(run);
    },
    dispose(): void {
      if (generation) return;
      generation++;
      const errors: unknown[] = [];
      for (const fn of callbacks) {
        try { fn(); } catch (error) { errors.push(error); }
      }
      callbacks.clear();
      if (errors.length) throw new AggregateError(errors, "Lifecycle cleanup failed");
    },
  };
  if (parent) scope.onDispose(parent.onDispose(() => scope.dispose()));
  return scope;
}
