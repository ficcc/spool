import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const root = createRoot(document.getElementById('root')!);

// Inside the Spool Windows app: the new screens. In a browser tab: the original web app.
if ('__TAURI_INTERNALS__' in window) {
  void Promise.all([import('./desktop/desktop.css'), import('./desktop/DesktopApp')]).then(([, m]) =>
    root.render(
      <StrictMode>
        <m.DesktopApp />
      </StrictMode>
    )
  );
} else {
  void Promise.all([import('./index.css'), import('./App')]).then(([, m]) =>
    root.render(
      <StrictMode>
        <m.App />
      </StrictMode>
    )
  );
}
