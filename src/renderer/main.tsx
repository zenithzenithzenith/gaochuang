import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { DockApp } from './DockApp';
import './styles.css';

const isDockView = new URLSearchParams(window.location.search).get('view') === 'dock';

if (isDockView) {
  document.documentElement.classList.add('dock-view-root');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isDockView ? <DockApp /> : <App />}
  </React.StrictMode>
);
