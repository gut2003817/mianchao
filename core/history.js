// 復原與重做。狀態是不可變的物件，所以只要留著舊的參考就好，不必深拷貝。

const LIMIT = 100;

export const createHistory = (present) => ({ past: [], present, future: [] });

export const commit = (h, next) => ({ past: [...h.past, h.present].slice(-LIMIT), present: next, future: [] });

export const undo = (h) =>
  h.past.length ? { past: h.past.slice(0, -1), present: h.past.at(-1), future: [h.present, ...h.future] } : h;

export const redo = (h) =>
  h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h;
