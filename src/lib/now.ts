import { useSyncExternalStore } from 'react';

// Current time as an external store, ticking once per second. Subscribing
// components re-render each second; nothing else does. (Reading Date.now()
// directly in render is impure and re-rendered the whole app every tick.)
const nowSecond = {
  subscribe(cb: () => void) {
    const iv = setInterval(cb, 1000);
    return () => clearInterval(iv);
  },
  getSnapshot() {
    return Math.floor(Date.now() / 1000);
  },
};
export const useNowSecond = () =>
  useSyncExternalStore(nowSecond.subscribe, nowSecond.getSnapshot);
