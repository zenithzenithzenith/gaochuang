import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { CreatorPanelApp } from './CreatorPanelApp';
import { DockApp } from './DockApp';
import { OnboardingApp } from './OnboardingApp';
import './styles.css';
import './workspace-surfaces.css';
import './auxiliary-panels.css';
import './utility-panels.css';
import './creator/production/composer-realism-submit.css';

const viewMode = new URLSearchParams(window.location.search).get('view');

if (viewMode === 'dock') {
  document.documentElement.classList.add('dock-view-root');
} else if (viewMode === 'creator') {
  document.documentElement.classList.add('creator-view-root');
} else if (viewMode === 'onboarding') {
  document.documentElement.classList.add('onboarding-view-root');
  document.documentElement.dataset.theme = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light';
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {viewMode === 'dock' ? <DockApp /> : viewMode === 'creator' ? <CreatorPanelApp /> : viewMode === 'onboarding' ? <OnboardingApp /> : <App />}
  </React.StrictMode>
);
