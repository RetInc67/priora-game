import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'chrome105',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {name: 'three-core', test: /three\/build\/three\.core/},
            {name: 'three-renderer', test: /three\/build\/three\.module/},
            {name: 'react', test: /node_modules\/(react|react-dom|scheduler)\//},
          ],
        },
      },
    },
  },
});
