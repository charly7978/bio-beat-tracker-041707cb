import { useRef, type MutableRefObject } from 'react';

/** Igual que useRef, difiere la creación del valor hasta el primer render. */
export function useLazyRef<T>(create: () => T): MutableRefObject<T> {
  const ref = useRef<T>();
  if (ref.current === undefined) ref.current = create();
  return ref as MutableRefObject<T>;
}
