import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  assertReadable,
  BUILT_IN_THEMES,
  contrastRatio,
  cssVariableName,
  deriveTheme,
  meetsAA,
  NEW_THEMES,
  parseCustomTheme,
  SHIPPED_THEMES,
  SHIPPED_THEME_IDS,
  THEME_LABELS,
  themeNameConflict,
  themeToCssRule,
  themeToCssText,
  themeToDerivation,
  THEME_TOKEN_NAMES,
  type ThemeTokens,
} from '@/lib/theme';

const SRC = dirname(fileURLToPath(import.meta.url));

/**
 * The stylesheets, read from disk.
 *
 * Read with `fs` rather than `import css from '@/index.css?raw'`: under
 * Vitest the CSS plugin claims `.css` before the raw transform runs, so a
 * raw import silently resolves to an empty string. `src/styles.test.ts` does
 * the same thing for the same reason.
 */
const indexCss = readFileSync(join(SRC, '..', 'index.css'), 'utf8');
const appearanceCss = readFileSync(join(SRC, '..', 'styles', 'appearance.css'), 'utf8');

interface CssBlock {
  selector: string;
  declarations: Record<string, string>;
}

/** The `--name: value` declarations of every rule in a stylesheet. */
function parseBlocks(source: string): CssBlock[] {
  const blocks: CssBlock[] = [];
  // Comments first: a comment can hold braces and `--name: value` lines, and
  // neither is a rule. The at-rules go too: `@tailwind base;` is not part of
  // the selector that follows it.
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@tailwind[^;]*;/g, '');
  const pattern = /([^{}]+)\{([^{}]*)\}/g;

  let match = pattern.exec(withoutComments);
  while (match) {
    const declarations: Record<string, string> = {};
    for (const declaration of match[2].split(';')) {
      const trimmed = declaration.trim();
      if (trimmed.length === 0) continue;
      const colon = trimmed.indexOf(':');
      if (colon < 0) continue;
      const name = trimmed.slice(0, colon).trim();
      if (!name.startsWith('--')) continue;
      declarations[name] = trimmed.slice(colon + 1).trim();
    }
    blocks.push({ selector: match[1].trim(), declarations });
    match = pattern.exec(withoutComments);
  }

  return blocks;
}

const indexBlocks = parseBlocks(indexCss);
const appearanceBlocks = parseBlocks(appearanceCss);

/** The rule that carries a theme's tokens, in the stylesheet that has it. */
function themeBlock(name: string, blocks: CssBlock[]): CssBlock | undefined {
  return blocks.find((block) => block.selector.includes(`[data-theme='${name}']`));
}

/** The `:root` rule, which the themes that do not set the fonts inherit. */
function rootBlock(blocks: CssBlock[]): CssBlock | undefined {
  return blocks.find((block) => block.selector.includes(':root'));
}

/** The theme ids the stylesheet declares, one per theme rule. */
function themeNames(blocks: CssBlock[]): string[] {
  const names: string[] = [];

  for (const block of blocks) {
    // A theme rule's selector is a list of theme selectors, and the shared
    // `:root` block may carry one of them too. A rule that selects anything
    // else — `[data-theme='contrast'] .ann-quad` — is not a theme rule.
    const parts = block.selector.split(',').map((part) => part.trim());
    const isThemeRule = parts.every(
      (part) => part === ':root' || /^\[data-theme='[^']+'\]$/.test(part),
    );
    if (!isThemeRule) continue;

    for (const part of parts) {
      const name = /^\[data-theme='([^']+)'\]$/.exec(part)?.[1];
      if (name) names.push(name);
    }
  }

  return names;
}

describe('the shipped themes', () => {
  it('matches the ten themes in src/index.css, token for token', () => {
    // The stylesheet is the source of truth and the code is the parsed copy.
    // If the two drift, the theme the reader sees is not the theme the code
    // thinks it is — and nothing else in the app would notice.
    //
    // All ten live in `index.css` now. Ember and Glacier started in
    // `src/styles/appearance.css` because the stylesheet was fenced while the
    // slice was built; the permanent home is the one that holds every other
    // theme, so a reader who edits it finds them all in one place.
    expect(SHIPPED_THEMES).toHaveLength(10);

    const root = rootBlock(indexBlocks);
    expect(root, 'index.css has no :root rule').toBeDefined();

    for (const theme of SHIPPED_THEMES) {
      const block = themeBlock(theme.name, indexBlocks);
      expect(block, `index.css has no [data-theme='${theme.name}'] rule`).toBeDefined();
      if (!block || !root) continue;

      for (const token of THEME_TOKEN_NAMES) {
        const variable = cssVariableName(token);
        const fromCss = block.declarations[variable] ?? root.declarations[variable];
        expect(fromCss, `${theme.name} declares no ${variable}`).toBeDefined();
        expect(theme.tokens[token], `${theme.name}.${token}`).toBe(fromCss);
      }
    }
  });

  it('declares no theme in src/index.css that the code does not know about', () => {
    // The other direction: a theme added to the stylesheet without a
    // matching entry in the code would be a theme the picker cannot offer.
    expect(themeNames(indexBlocks).sort()).toEqual(
      SHIPPED_THEMES.map((theme) => theme.name).sort(),
    );
  });

  it('fills in every token of the two themes this slice adds', () => {
    expect(NEW_THEMES).toHaveLength(2);

    for (const theme of NEW_THEMES) {
      for (const token of THEME_TOKEN_NAMES) {
        expect(theme.tokens[token], `${theme.name}.${token}`).toBeTruthy();
      }
    }
  });

  it('matches the two new themes against the stylesheet that holds them', () => {
    // They live in `src/styles/appearance.css` until the orchestrator gives
    // them a permanent home in `src/index.css`, so the lookup takes either.
    for (const theme of NEW_THEMES) {
      const block = themeBlock(theme.name, indexBlocks) ?? themeBlock(theme.name, appearanceBlocks);
      expect(block, `no rule for [data-theme='${theme.name}']`).toBeDefined();
      if (!block) continue;

      for (const token of THEME_TOKEN_NAMES) {
        expect(theme.tokens[token], `${theme.name}.${token}`).toBe(
          block.declarations[cssVariableName(token)],
        );
      }
    }
  });

  it('gives the two new themes genuinely different characters', () => {
    const [warm, cold] = NEW_THEMES;
    expect(warm).toBeDefined();
    expect(cold).toBeDefined();
    if (!warm || !cold) return;

    // One warm and low-contrast, one cold and high-contrast.
    const warmHue = Number(/^(\d+)/.exec(warm.tokens.background)?.[1]);
    const coldHue = Number(/^(\d+)/.exec(cold.tokens.background)?.[1]);
    expect(warmHue).toBeGreaterThanOrEqual(0);
    expect(coldHue).toBeGreaterThanOrEqual(0);

    const warmContrast = contrastRatio(warm.tokens.foreground, warm.tokens.background);
    const coldContrast = contrastRatio(cold.tokens.foreground, cold.tokens.background);
    expect(coldContrast).toBeGreaterThan(warmContrast);
  });

  it('keeps the name of every theme unique', () => {
    const names = SHIPPED_THEMES.map((theme) => theme.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('labels every shipped theme by its id', () => {
    for (const theme of SHIPPED_THEMES) {
      expect(THEME_LABELS[theme.name]).toBe(theme.label);
    }
  });

  it('lists the shipped theme ids once', () => {
    expect(SHIPPED_THEME_IDS).toHaveLength(SHIPPED_THEMES.length);
    expect(new Set(SHIPPED_THEME_IDS).size).toBe(SHIPPED_THEME_IDS.length);
  });
});

describe('cssVariableName', () => {
  it('maps a token name to the custom property that carries it', () => {
    expect(cssVariableName('background')).toBe('--background');
    expect(cssVariableName('borderSubtle')).toBe('--border-subtle');
    expect(cssVariableName('accentForeground')).toBe('--accent-foreground');
    expect(cssVariableName('mutedForeground')).toBe('--muted-foreground');
    expect(cssVariableName('fontSans')).toBe('--font-sans');
  });

  it('is the only place the mapping exists', () => {
    // Every token the app writes has to have a variable name that follows
    // the same rule, or one of them lands somewhere the stylesheet is not
    // looking.
    for (const token of THEME_TOKEN_NAMES) {
      expect(cssVariableName(token)).toMatch(/^--[a-z]+(-[a-z]+)*$/);
    }
  });
});

describe('themeToCssText', () => {
  it('ends every declaration with a semicolon', () => {
    const css = themeToCssText(BUILT_IN_THEMES[0].tokens);
    const declarations = css.split('\n').filter((line) => line.trim().length > 0);

    expect(declarations).toHaveLength(THEME_TOKEN_NAMES.length);
    for (const declaration of declarations) {
      expect(declaration.trim().endsWith(';')).toBe(true);
    }
  });

  it('writes the values as HSL triplets, never as hex', () => {
    // The stylesheet reads these through `hsl(var(--background))`, so a hex
    // value here would not be a colour but a syntax error.
    const css = themeToCssText(BUILT_IN_THEMES[0].tokens);
    expect(css).not.toContain('#');
    expect(css).toContain('--background: 40 30% 97%;');
  });

  it('closes the rule it opens', () => {
    const rule = themeToCssRule('paper', BUILT_IN_THEMES[0].tokens);
    expect(rule.startsWith("[data-theme='paper'] {")).toBe(true);
    expect(rule.trimEnd().endsWith('}')).toBe(true);
    expect(rule.split('{').length).toBe(rule.split('}').length);
  });

  it('escapes a name that would close the rule early', () => {
    // A theme name goes into a quoted attribute selector, so a quote in it
    // has to be escaped or the rule ends before the declarations do.
    const rule = themeToCssRule("evil' name", BUILT_IN_THEMES[0].tokens);
    const selector = rule.slice(0, rule.indexOf('{'));

    // A quote is escaped when an odd number of backslashes precedes it.
    const unescapedQuotes = (text: string): number => {
      let count = 0;
      for (let i = 0; i < text.length; i += 1) {
        if (text[i] !== "'") continue;
        let backslashes = 0;
        for (let j = i - 1; j >= 0 && text[j] === '\\'; j -= 1) backslashes += 1;
        if (backslashes % 2 === 0) count += 1;
      }
      return count;
    };

    expect(unescapedQuotes(selector)).toBe(2);
    expect(rule.trimEnd().endsWith('}')).toBe(true);
  });
});

describe('contrast maths', () => {
  it('scores black on white at 21 and a colour on itself at 1', () => {
    expect(contrastRatio('0 0% 0%', '0 0% 100%')).toBeCloseTo(21, 5);
    expect(contrastRatio('40 30% 97%', '40 30% 97%')).toBeCloseTo(1, 5);
  });

  it('reads hex as well as the HSL triplets the tokens use', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#000', 'hsl(0 0% 100%)')).toBeCloseTo(21, 5);
  });

  it('scores a colour it cannot read as no contrast at all', () => {
    // Not a pass: a pair that cannot be measured has not been shown to be
    // readable, and must not slip through as one.
    expect(contrastRatio('not a colour', '0 0% 0%')).toBe(0);
    expect(contrastRatio('', '')).toBe(0);
  });

  it('holds the AA bar at 4.5 for text and 3 for large text', () => {
    expect(meetsAA(4.5)).toBe(true);
    expect(meetsAA(4.49)).toBe(false);
    expect(meetsAA(3)).toBe(false);
    expect(meetsAA(3, true)).toBe(true);
    expect(meetsAA(2.99, true)).toBe(false);
  });
});

describe('deriveTheme', () => {
  it('derives a readable theme at every hue', () => {
    // The whole range, not three samples: the derivation has to hold for
    // the hue the reader actually picks.
    for (let hue = 0; hue < 360; hue += 1) {
      for (const mode of ['light', 'dark'] as const) {
        const tokens = deriveTheme({
          baseHue: hue,
          saturation: 40,
          accentHue: (hue + 180) % 360,
          mode,
        });

        const foreground = contrastRatio(tokens.foreground, tokens.background);
        expect(foreground, `hue ${hue} ${mode}: body text on the page`).toBeGreaterThanOrEqual(4.5);

        const report = assertReadable(tokens);
        expect(report.failures, `hue ${hue} ${mode}`).toEqual([]);
      }
    }
  });

  it('derives a readable theme at every saturation', () => {
    for (let saturation = 0; saturation <= 100; saturation += 5) {
      for (const mode of ['light', 'dark'] as const) {
        const tokens = deriveTheme({
          baseHue: 200,
          saturation,
          accentHue: 20,
          mode,
        });
        const report = assertReadable(tokens);
        expect(report.failures, `saturation ${saturation} ${mode}`).toEqual([]);
      }
    }
  });

  it('takes the accent from the accent hue and the rest from the base hue', () => {
    const tokens = deriveTheme({
      baseHue: 200,
      saturation: 40,
      accentHue: 20,
      mode: 'light',
    });

    expect(tokens.accent.startsWith('20 ')).toBe(true);
    expect(tokens.background.startsWith('200 ')).toBe(true);
    expect(tokens.surface.startsWith('200 ')).toBe(true);
  });

  it('makes a dark theme dark and a light theme light', () => {
    const light = deriveTheme({ baseHue: 200, saturation: 30, accentHue: 20, mode: 'light' });
    const dark = deriveTheme({ baseHue: 200, saturation: 30, accentHue: 20, mode: 'dark' });

    const lightness = (triplet: string) => Number(/(\d+)%$/.exec(triplet)?.[1]);
    expect(lightness(light.background)).toBeGreaterThan(lightness(dark.background));
    expect(lightness(light.foreground)).toBeLessThan(lightness(dark.foreground));
  });

  it('gives the same theme the same tokens every time', () => {
    const options = { baseHue: 42, saturation: 33, accentHue: 199, mode: 'dark' as const };
    expect(deriveTheme(options)).toEqual(deriveTheme(options));
  });

  it('round-trips a theme back to the knobs that made it', () => {
    const tokens = deriveTheme({ baseHue: 42, saturation: 33, accentHue: 199, mode: 'dark' });
    const knobs = themeToDerivation(tokens);

    expect(knobs.baseHue).toBe(42);
    expect(knobs.saturation).toBe(33);
    expect(knobs.accentHue).toBe(199);
    expect(knobs.mode).toBe('dark');
  });
});

describe('assertReadable', () => {
  it('names the pair that failed', () => {
    const broken: ThemeTokens = { ...BUILT_IN_THEMES[0].tokens, foreground: '40 30% 97%' };
    const report = assertReadable(broken);

    expect(report.ok).toBe(false);
    expect(report.failures.join(' ')).toContain('body text on the page');
  });

  it('passes a theme that is readable', () => {
    const report = assertReadable(BUILT_IN_THEMES[0].tokens);
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe('parseCustomTheme', () => {
  const valid = {
    name: 'Evening',
    label: 'Evening',
    tokens: BUILT_IN_THEMES[0].tokens,
  };

  it('reads a well-formed theme back', () => {
    const parsed = parseCustomTheme(valid);
    expect(parsed).not.toBeNull();
    expect(parsed?.name).toBe('Evening');
    expect(parsed?.tokens.background).toBe(BUILT_IN_THEMES[0].tokens.background);
  });

  it('refuses a theme that is missing a token', () => {
    const broken = { ...valid, tokens: { ...valid.tokens, background: undefined } };
    expect(parseCustomTheme(broken)).toBeNull();
  });

  it('refuses a theme that is missing most of its tokens', () => {
    expect(parseCustomTheme({ name: 'Half', tokens: { background: '40 30% 97%' } })).toBeNull();
  });

  it('refuses a theme whose colour is not a colour', () => {
    const broken = { ...valid, tokens: { ...valid.tokens, background: 'burnt sienna' } };
    expect(parseCustomTheme(broken)).toBeNull();
  });

  it('refuses a theme with no name', () => {
    expect(parseCustomTheme({ ...valid, name: '   ' })).toBeNull();
    expect(parseCustomTheme({ ...valid, name: 42 })).toBeNull();
  });

  it('refuses anything that is not a theme at all', () => {
    expect(parseCustomTheme(null)).toBeNull();
    expect(parseCustomTheme(undefined)).toBeNull();
    expect(parseCustomTheme('Evening')).toBeNull();
    expect(parseCustomTheme([])).toBeNull();
    expect(parseCustomTheme(7)).toBeNull();
  });

  it('refuses a theme whose radius is not a length', () => {
    const broken = { ...valid, tokens: { ...valid.tokens, radius: 'round' } };
    expect(parseCustomTheme(broken)).toBeNull();
  });
});

describe('themeNameConflict', () => {
  it('refuses a name that is a built-in theme’s identifier', () => {
    expect(themeNameConflict('paper')).toContain('built-in theme');
  });

  it('refuses a name that is a built-in theme’s label', () => {
    // "Save as Paper Light" must not put a second Paper Light in the picker.
    expect(themeNameConflict('Paper Light')).toContain('already the name');
  });

  it('refuses an empty name', () => {
    expect(themeNameConflict('   ')).not.toBeNull();
  });

  it('accepts a name the reader invented', () => {
    expect(themeNameConflict('Evening')).toBeNull();
  });
});
