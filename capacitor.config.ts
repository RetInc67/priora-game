import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.retinc.priora',
  appName: 'Priora Game',
  webDir: 'dist',
  server: {
    androidScheme: 'http'
  }
};

export default config;
