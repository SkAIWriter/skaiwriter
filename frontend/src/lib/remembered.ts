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

/** A number remembered in this browser only, such as a panel's width. */
export function useRememberedNumber(key: string, initial: number): [number, (v: number) => void] {
  const [value, setValue] = useState(() => {
    try {
      const v = Number(localStorage.getItem(key));
      return localStorage.getItem(key) !== null && Number.isFinite(v) ? v : initial;
    } catch {
      return initial;
    }
  });
  const set = (v: number) => {
    setValue(v);
    try {
      localStorage.setItem(key, String(v));
    } catch {
      /* per-browser convenience only */
    }
  };
  return [value, set];
}
