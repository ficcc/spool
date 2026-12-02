import { useEffect, useState } from 'react';
import { DownloadWindow } from './DownloadWindow';
import { GrabWindow } from './GrabWindow';
import { MainWindow } from './MainWindow';

/** The Windows app: the main window, or one download's own window (#/download/<id>). */
export function DesktopApp() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const g = hash.match(/^#\/grab\/([A-Za-z0-9_-]+)/);
  if (g) return <GrabWindow id={g[1]} />;
  const m = hash.match(/^#\/download\/([A-Za-z0-9_-]+)/);
  return m ? <DownloadWindow id={m[1]} /> : <MainWindow />;
}
