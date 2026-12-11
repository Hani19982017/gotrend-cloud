// Holds files picked from the camera / file chooser until the entry form takes them.
// `scan` = they came from the camera → the entry form opens the document scanner (crop + straighten) first.
let pending: File[] = [];
let pendingScan = false;
let lastYm: string | null = null;

export const captureStore = {
  set(files: File[], opts: { scan?: boolean } = {}) {
    pending = files;
    pendingScan = !!opts.scan;
  },
  peek(): File[] {
    return pending;
  },
  wantsScan() {
    return pendingScan;
  },
  clear() {
    pending = [];
    pendingScan = false;
  },
  setYm(ym: string) {
    lastYm = ym;
  },
  ym() {
    return lastYm;
  },
};
