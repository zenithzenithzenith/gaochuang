/// <reference types="vite/client" />
import type { GaoChuangApi } from '../shared/types';

declare global {
  interface Window {
    gaoChuangApi: GaoChuangApi;
  }
}
