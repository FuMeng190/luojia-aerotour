/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        whu: {
          paper: '#F6F3EC',
          surface: '#FCFBF8',
          cream: '#EBE5D8',
          border: '#DDD5C5',
          jade: '#1B4D3E',
          'jade-dark': '#143B2F',
          'jade-soft': '#E6EFEA',
          sakura: '#B84A62',
          'sakura-soft': '#F8EAEE',
          vermilion: '#A64432',
          'vermilion-soft': '#F8EAE7',
          bronze: '#9A7638',
          'bronze-soft': '#F5EFE2',
          ink: '#1E2421',
          muted: '#5A635E',
          subtle: '#848C87',
        },
      },
      fontFamily: {
        serif: [
          '"Songti SC"',
          '"Noto Serif CJK SC"',
          '"STSong"',
          '"Source Han Serif SC"',
          'Georgia',
          'serif',
        ],
        sans: [
          '"PingFang SC"',
          '"Noto Sans CJK SC"',
          '"Microsoft YaHei"',
          'ui-sans-serif',
          'system-ui',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          '"Fira Code"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
}
