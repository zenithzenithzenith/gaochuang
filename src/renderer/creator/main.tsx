import React from 'react';
import ReactDOM from 'react-dom/client';
import '../styles.css';
import './creator.css';
import { CreatorSampleApp } from './CreatorSampleApp';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <CreatorSampleApp />
  </React.StrictMode>
);
