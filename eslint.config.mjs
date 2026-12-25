import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

// Patterns are relative to this folder. A checkout that itself sits in .factory/ is still linted.
const ignores = ['.factory/**', 'factory/**', '.claude/**', '.next/**', 'src/generated/**', 'next-env.d.ts'];

const config = [{ ignores }, ...nextVitals, ...nextTypescript];

export default config;
