// One place that opens the camera for receipts and documents: the live scanner inside the app (finds the paper,
// takes and crops the photo by itself), or the phone's own camera where the browser cannot give the app a camera.
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import LiveScanner from '../components/LiveScanner';

export type CameraRequest = {
  /** cropped: only the paper (ready to save). Not cropped: the whole photo, send it through the editor. */
  onFile: (file: File, cropped: boolean) => void;
  /** Open the phone's own camera (a file input with capture). Called during a tap. */
  fallback: () => void;
};

const Ctx = createContext<{ open: (r: CameraRequest) => void }>({ open: (r) => r.fallback() });

export const liveCameraPossible = () =>
  typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;

export function CameraProvider({ children }: { children: React.ReactNode }) {
  const [req, setReq] = useState<CameraRequest | null>(null);
  const open = useCallback((r: CameraRequest) => {
    // still inside the tap here, so the phone's camera may open right away when the live one is not possible
    if (!liveCameraPossible()) return r.fallback();
    setReq(r);
  }, []);
  const value = useMemo(() => ({ open }), [open]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {req && (
        <LiveScanner
          onFile={(f, cropped) => { setReq(null); req.onFile(f, cropped); }}
          onFallback={() => { setReq(null); req.fallback(); }}
          onClose={() => setReq(null)}
        />
      )}
    </Ctx.Provider>
  );
}

export const useCamera = () => useContext(Ctx);
