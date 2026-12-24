import { useEffect, useRef, type RefObject } from "react";

/** The latest `value`, for code that outlives the render it was written in (an editor extension, an await).
 *  The ref is updated in an effect: during a render, and in effects declared before this hook, it still holds
 *  the value of the previous render. A ref that must be current during the render is assigned there instead. */
export function useAfterRenderRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useEffect(() => { ref.current = value; }, [value]);
  return ref;
}
