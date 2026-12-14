/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: { 950: '#07080a', 900: '#0b0d10', 800: '#111418', 700: '#181c21', 600: '#222830', 500: '#2e3640' },
        lime: { DEFAULT: '#b6ff3b', dim: '#8fd11f', glow: 'rgba(182,255,59,0.35)' },
      },
      fontFamily: {
        display: ['"Space Grotesk"', 'Inter', 'system-ui', 'sans-serif'],
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};
