import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';
// The stylesheets a slice owns outright. Keeping them out of `index.css`
// means two agents working on the same area never edit the same file, and the
// rules stay next to the components that use them.
import './styles/accessibility.css';
import './styles/appearance.css';
import './styles/ink.css';
import './styles/narration.css';
import './styles/navigation.css';
import './styles/reader.css';
import './styles/study.css';
import './styles/mobile.css';
import './styles/ui-polish.css';
import { installAutoHideScrollbars } from './lib/scrollbarAutoHide';

// Scrollbars fade in only while their pane is actually scrolling.
installAutoHideScrollbars();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
