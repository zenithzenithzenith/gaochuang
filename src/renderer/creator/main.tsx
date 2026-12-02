import React from 'react';
import ReactDOM from 'react-dom/client';
import { CreatorSampleApp } from './CreatorSampleApp';
import '../styles.css';
import './creator.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <CreatorSampleApp />
  </React.StrictMode>
);
