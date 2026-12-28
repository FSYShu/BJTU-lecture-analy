import containerQueries from '@tailwindcss/container-queries';

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  future: {
    hoverOnlyWhenSupported: true,
  },
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        primary: {
          50: '#eef6f4', 100: '#d3e8e3', 200: '#a9d1c9', 300: '#7ab8ac',
          400: '#4d9b8e', 500: '#2f7d70', 600: '#246559',
          700: '#1e5247', 800: '#193e36', 900: '#133028',
        },
        accent: {
          50: '#f4f1ec', 100: '#ebe0d0', 200: '#d8c8a8',
          500: '#b08050', 600: '#8e6840', 700: '#704838',
          800: '#523828', 900: '#3a2820',
        },
        success: {
          50: '#edf6f0', 100: '#d0e8d6', 200: '#a5d1af', 300: '#76b884',
          400: '#4b9b5e', 500: '#2f7d44', 600: '#256537',
          700: '#1f522d', 800: '#193e23', 900: '#13301b',
        },
        warning: {
          50: '#f6f4ed', 100: '#e8e3d0', 200: '#d1c9a5', 300: '#b8ac76',
          400: '#9b8e4b', 500: '#7d702f', 600: '#655825',
          700: '#52471f', 800: '#3e3519', 900: '#302813',
        },
        danger: {
          50: '#f6eded', 100: '#e8d3d3', 200: '#d1a9a9', 300: '#b87676',
          400: '#9b4b4b', 500: '#7d2f2f', 600: '#652525',
          700: '#521f1f', 800: '#3e1919', 900: '#301313',
        },
        gray: {
          25: '#fcfaf7', 50: '#faf8f5', 100: '#ede9e1', 200: '#e2dbd3',
          300: '#cbc6c1',400: '#a39e98', 500: '#807a74', 600: '#635e59',
          700: '#4a4642', 725: '#423f3b', 750: '#3c3935', 775: '#363330',
          800: '#2f2c29', 825: '#262321', 900: '#1c1a18',
        },
      },
    },
  },
  plugins: [containerQueries],
};
