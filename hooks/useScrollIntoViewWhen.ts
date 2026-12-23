import { useEffect, useRef, type RefObject } from "react";

/** Brings the element into view when `active` turns true. On small screens the racks scroll; on large ones this does nothing. */
export function useScrollIntoViewWhen<T extends HTMLElement>(active: boolean): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const wasActive = useRef(active);

  useEffect(() => {
    if (active && !wasActive.current) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    wasActive.current = active;
  }, [active]);

  return ref;
}
