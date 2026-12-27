type UIFont = {
  id: string;
  name: string;
  family?: string;
  load: () => Promise<unknown>;
};

type UIFontGroup = {
  id: 'chinese' | 'sans' | 'serif' | 'mono';
  fonts: UIFont[];
};

function variableFont(id: string, name: string, load: UIFont['load']): UIFont {
  return { id, name, family: `${name} Variable`, load };
}

export const uiFontGroups: UIFontGroup[] = [
  {
    id: 'chinese',
    fonts: [
      variableFont('noto-sans-sc', 'Noto Sans SC', () => import('@fontsource-variable/noto-sans-sc/wght.css')),
      variableFont('noto-serif-sc', 'Noto Serif SC', () => import('@fontsource-variable/noto-serif-sc/wght.css')),
      {
        id: 'lxgw-wenkai',
        name: 'LXGW WenKai',
        load: () => import('@fontsource/lxgw-wenkai/400.css'),
      },
      {
        id: 'zcool-xiaowei',
        name: 'ZCOOL XiaoWei',
        load: () => import('@fontsource/zcool-xiaowei/400.css'),
      },
      {
        id: 'zcool-qingke-huangyou',
        name: 'ZCOOL QingKe HuangYou',
        load: () => import('@fontsource/zcool-qingke-huangyou/400.css'),
      },
      {
        id: 'ma-shan-zheng',
        name: 'Ma Shan Zheng',
        load: () => import('@fontsource/ma-shan-zheng/400.css'),
      },
    ],
  },
  {
    id: 'sans',
    fonts: [
      variableFont('inter', 'Inter', () => import('@fontsource-variable/inter/wght.css')),
      variableFont('roboto', 'Roboto', () => import('@fontsource-variable/roboto/wght.css')),
      variableFont('open-sans', 'Open Sans', () => import('@fontsource-variable/open-sans/wght.css')),
      variableFont('source-sans-3', 'Source Sans 3', () => import('@fontsource-variable/source-sans-3/wght.css')),
      variableFont('dm-sans', 'DM Sans', () => import('@fontsource-variable/dm-sans/wght.css')),
      variableFont('manrope', 'Manrope', () => import('@fontsource-variable/manrope/wght.css')),
      variableFont('montserrat', 'Montserrat', () => import('@fontsource-variable/montserrat/wght.css')),
      variableFont('nunito-sans', 'Nunito Sans', () => import('@fontsource-variable/nunito-sans/wght.css')),
      variableFont('lexend', 'Lexend', () => import('@fontsource-variable/lexend/wght.css')),
      variableFont('work-sans', 'Work Sans', () => import('@fontsource-variable/work-sans/wght.css')),
    ],
  },
  {
    id: 'serif',
    fonts: [
      variableFont('lora', 'Lora', () => import('@fontsource-variable/lora/wght.css')),
      variableFont('merriweather', 'Merriweather', () => import('@fontsource-variable/merriweather/wght.css')),
      variableFont('source-serif-4', 'Source Serif 4', () => import('@fontsource-variable/source-serif-4/wght.css')),
      variableFont('literata', 'Literata', () => import('@fontsource-variable/literata/wght.css')),
      variableFont('playfair-display', 'Playfair Display', () => import('@fontsource-variable/playfair-display/wght.css')),
    ],
  },
  {
    id: 'mono',
    fonts: [
      variableFont('jetbrains-mono', 'JetBrains Mono', () => import('@fontsource-variable/jetbrains-mono/wght.css')),
      variableFont('fira-code', 'Fira Code', () => import('@fontsource-variable/fira-code/wght.css')),
      {
        id: 'ibm-plex-mono',
        name: 'IBM Plex Mono',
        load: () => Promise.all([
          import('@fontsource/ibm-plex-mono/400.css'),
          import('@fontsource/ibm-plex-mono/600.css'),
          import('@fontsource/ibm-plex-mono/700.css'),
        ]),
      },
    ],
  },
];

export const defaultUIFont = 'default';
const storageKey = 'sophia-ui-font';
const fonts = new Map(uiFontGroups.flatMap(group => group.fonts.map(font => [font.id, font])));

export function getUIFontPreference(): string {
  return document.documentElement.dataset.uiFont ?? defaultUIFont;
}

export function restoreUIFontPreference(): void {
  try {
    const id = window.localStorage.getItem(storageKey);
    if (id) applyUIFont(fonts.get(id));
  } catch {
    // Use the default if browser storage is unavailable.
  }
}

export function setUIFontPreference(id: string): void {
  const font = fonts.get(id);
  if (!font && id !== defaultUIFont) return;
  applyUIFont(font);
  try {
    if (font) {
      window.localStorage.setItem(storageKey, id);
    } else {
      window.localStorage.removeItem(storageKey);
    }
  } catch {
    // Keep the selection for this page if browser storage is unavailable.
  }
}

function applyUIFont(font: UIFont | undefined): void {
  const root = document.documentElement;
  if (!font) {
    delete root.dataset.uiFont;
    root.style.removeProperty('--font-ui');
    return;
  }

  root.dataset.uiFont = font.id;
  root.style.setProperty('--font-ui', `"${font.family ?? font.name}"`);
  font.load().catch(error => console.warn(`Failed to load UI font ${font.name}`, error));
}
