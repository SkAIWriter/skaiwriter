import { useState } from 'react';

/** An on/off choice remembered in this browser only (a per-viewer convenience; storage can be blocked). */
export function useRememberedFlag(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? initial : v === '1';
    } catch {
      return initial;
    }
  });
  const set = (v: boolean) => {
    setValue(v);
    try {
      localStorage.setItem(key, v ? '1' : '0');
    } catch {
      /* per-browser convenience only */
    }
  };
  return [value, set];
}
