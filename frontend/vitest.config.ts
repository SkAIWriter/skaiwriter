import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/** The page's tests: sample merge records rendered in jsdom, with no server (spec §10.4's guards). */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.tsx'],
  },
});
