const FONT = ['Inter Variable', 'Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'];

// Satu biru untuk semua aksen; indigo/sky/cyan dilipat ke skala yang sama.
const BLUE = {
  50: '#F0F7FF', 100: '#E0EFFF', 200: '#BFDFFF', 300: '#8CC5FF', 400: '#4DA3FF',
  500: '#0A84FF', 600: '#0071E3', 700: '#005BB8', 800: '#00478F', 900: '#0B3A6B', 950: '#0A2644',
};
// Abu-abu netral Apple.
const NEUTRAL = {
  50: '#FAFAFC', 100: '#F2F2F5', 200: '#E8E8ED', 300: '#D2D2D7', 400: '#86868B',
  500: '#6E6E73', 600: '#58585D', 700: '#3A3A3C', 800: '#2C2C2E', 900: '#1C1C1E', 950: '#111113',
};
const GREEN = {
  50: '#F0FBF3', 100: '#DDF6E4', 200: '#BAECC8', 300: '#85DC9D', 400: '#4CCB70',
  500: '#30B858', 600: '#1F8A40', 700: '#196E34', 800: '#16572B', 900: '#134824', 950: '#0A2A15',
};
// Dulu oranye; sekarang biru baja agar peringatan menyatu dengan tema biru putih (bahaya tetap merah).
const AMBER = {
  50: '#F2F6FB', 100: '#E3ECF6', 200: '#C9DAEC', 300: '#A3BFDD', 400: '#7BA1CB',
  500: '#4F7DAB', 600: '#3B658F', 700: '#305375', 800: '#29455F', 900: '#253B50', 950: '#172636',
};
const RED = {
  50: '#FFF2F1', 100: '#FFE3E1', 200: '#FFC9C5', 300: '#FF9F98', 400: '#FF6961',
  500: '#F5382C', 600: '#D12A20', 700: '#AD2119', 800: '#8C1E18', 900: '#741E19', 950: '#3F0B08',
};

// Hanya untuk ikon jenis fungsi di program: bilas dan obat.
const AQUA = { 300: '#7CCFD6', 500: '#22A3AE', 700: '#14707A' };
const PLUM = { 300: '#B9AEEB', 500: '#7C69D3', 700: '#5644A6' };

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    fontFamily: {
      sans: FONT,
      satoshi: FONT,
      mono: FONT,
    },
    // Skala berat tipis: halaman memakai font-bold di ratusan tempat, jadi hierarki diatur di sini.
    fontWeight: {
      thin: '200',
      light: '300',
      normal: '400',
      medium: '450',
      semibold: '500',
      bold: '550',
      extrabold: '560',
      black: '600',
    },
    borderRadius: {
      none: '0',
      sm: '5px',
      DEFAULT: '7px',
      md: '8px',
      lg: '10px',
      xl: '14px',
      '2xl': '20px',
      '3xl': '26px',
      full: '9999px',
    },
    extend: {
      colors: {
        current: 'currentColor',
        transparent: 'transparent',
        white: '#FFFFFF',
        black: '#1D1D1F',
        'black-2': '#111113',
        body: '#6E6E73',
        bodydark: '#A1A1A6',
        bodydark1: '#F5F5F7',
        bodydark2: '#98989D',
        primary: '#0071E3',
        secondary: '#64B5FF',
        stroke: '#E5E5EA',
        gray: { DEFAULT: '#F2F2F5', ...NEUTRAL },
        slate: NEUTRAL,
        zinc: NEUTRAL,
        blue: BLUE,
        indigo: BLUE,
        sky: BLUE,
        cyan: BLUE,
        emerald: GREEN,
        green: GREEN,
        amber: AMBER,
        orange: AMBER,
        rose: RED,
        aqua: AQUA,
        plum: PLUM,
        red: RED,
        graydark: '#2C2C2E',
        'gray-2': '#FAFAFC',
        'gray-3': '#FAFAFC',
        whiten: '#F5F5F7',
        whiter: '#F2F2F5',
        boxdark: '#1C1C1E',
        'boxdark-2': '#111113',
        strokedark: '#333336',
        'form-strokedark': '#3A3A3C',
        'form-input': '#161618',
        'meta-1': '#F5382C',
        'meta-2': '#F2F2F5',
        'meta-3': '#30B858',
        'meta-4': '#2A2A2D',
        'meta-5': '#0A84FF',
        'meta-6': '#4F7DAB',
        'meta-7': '#F48489',
        'meta-8': '#A3BFDD',
        'meta-9': '#E5E5EA',
        success: '#30B858',
        danger: '#F5382C',
        warning: '#4F7DAB',
        teal: '#46B8A2',
      },
      spacing: {
        '0.2': '0.125rem',
        '4.5': '1.125rem',
        '8.5': '2.125rem',
      },
      scale: {
        102: '1.02',
      },
      backdropBlur: {
        xs: '2px',
      },
      boxShadow: {
        '2xs': '0 1px 1px rgba(0, 0, 0, 0.03)',
        xs: '0 1px 2px rgba(0, 0, 0, 0.04)',
        sm: '0 1px 2px rgba(0, 0, 0, 0.04)',
        DEFAULT: '0 1px 3px rgba(0, 0, 0, 0.05)',
        default: '0 1px 3px rgba(0, 0, 0, 0.05)',
        card: '0 1px 2px rgba(0, 0, 0, 0.03), 0 8px 24px -16px rgba(0, 0, 0, 0.12)',
        'card-dark': '0 4px 16px rgba(0, 0, 0, 0.35)',
        md: '0 4px 14px -4px rgba(0, 0, 0, 0.10)',
        lg: '0 10px 30px -10px rgba(0, 0, 0, 0.16)',
        xl: '0 18px 44px -14px rgba(0, 0, 0, 0.20)',
        '2xl': '0 30px 80px -20px rgba(0, 0, 0, 0.30)',
        1: '0 1px 2px rgba(0, 0, 0, 0.04)',
        2: '0 4px 14px -4px rgba(0, 0, 0, 0.10)',
      },
      zIndex: {
        999999: '999999',
        99999: '99999',
        9999: '9999',
        999: '999',
        99: '99',
        9: '9',
        1: '1',
      },
    },
  },
  plugins: [],
}
