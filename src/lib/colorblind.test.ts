import { describe, expect, it } from 'vitest';
import {
  AA_CONTRAST_LARGE,
  AA_CONTRAST_NORMAL,
  COLORBLIND_SAFE_PALETTE,
  COLOUR_VISION_DEFICIENCIES,
  HIGHLIGHT_MIN_DELTA_E,
  STANDARD_PALETTE,
  contrastRatio,
  deltaE,
  formatHex,
  isDistinguishable,
  meetsAA,
  parseHex,
  paletteFor,
  relativeLuminance,
  rgbToLab,
  simulateDeficiency,
  srgbToLinear,
  type ColourVisionDeficiency,
} from '@/lib/colorblind';
import { HIGHLIGHT_COLORS } from '@/lib/annotations';

/**
 * The colour module is the one place in the app where a wrong answer is
 * invisible: a palette that is not colourblind-safe looks fine to the person
 * who wrote it. So the tests assert *properties that follow from the model* —
 * neutrals are untouched, red stops being red, blue gains green — rather
 * than recording the output of one run.
 */

/** The simulated colour of a hex value under a deficiency. */
function simulate(hex: string, kind: ColourVisionDeficiency): [number, number, number] {
  const rgb = parseHex(hex);
  if (!rgb) throw new Error(`not a colour: ${hex}`);
  return simulateDeficiency([rgb.r, rgb.g, rgb.b], kind);
}

describe('srgbToLinear', () => {
  it('anchors at black and white', () => {
    // The transfer function is the identity of the sRGB standard's endpoints:
    // 0 stays 0 and 255 becomes 1.
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(255)).toBe(1);
  });

  it('applies the exact piecewise curve above the toe', () => {
    // Mid grey is the value the curve is usually checked against. 128/255
    // normalised, then the sRGB power curve: ((c + 0.055) / 1.055) ^ 2.4.
    const c = 128 / 255;
    expect(srgbToLinear(128)).toBeCloseTo(Math.pow((c + 0.055) / 1.055, 2.4), 10);
  });

  it('uses the linear segment below the toe rather than the power curve', () => {
    // Below 0.04045 the standard is linear, not a power curve. The two
    // disagree at the very bottom, and that is where a dim highlight lives.
    const c = 8 / 255;
    expect(srgbToLinear(8)).toBeCloseTo(c / 12.92, 10);
  });

  it('clamps and rejects nonsense', () => {
    expect(srgbToLinear(-40)).toBe(0);
    expect(srgbToLinear(900)).toBe(1);
    expect(srgbToLinear(Number.NaN)).toBe(0);
  });
});

describe('parseHex', () => {
  it('reads the long form', () => {
    expect(parseHex('#4ade80')).toEqual({ r: 74, g: 222, b: 128 });
  });

  it('reads the short form by doubling each digit', () => {
    expect(parseHex('#abc')).toEqual({ r: 0xaa, g: 0xbb, b: 0xcc });
  });

  it('ignores an alpha channel', () => {
    expect(parseHex('#4ade80ff')).toEqual({ r: 74, g: 222, b: 128 });
  });

  it('refuses anything that is not a colour', () => {
    // A colour that cannot be read has to be `null` rather than a guess: a
    // silently black highlight is worse than no highlight.
    expect(parseHex('rebeccapurple')).toBeNull();
    expect(parseHex('#12345')).toBeNull();
    expect(parseHex('')).toBeNull();
  });

  it('round-trips through formatHex', () => {
    expect(formatHex({ r: 74, g: 222, b: 128 })).toBe('#4ade80');
  });
});

describe('simulateDeficiency', () => {
  it('leaves a neutral colour exactly where it was', () => {
    // A grey sits *on* the neutral axis, so folding it onto the dichromat's
    // gamut cannot move it. If this fails, the simulation is not a projection
    // and every other number in the module is meaningless.
    for (const kind of COLOUR_VISION_DEFICIENCIES) {
      expect(simulate('#ffffff', kind)).toEqual([255, 255, 255]);
      expect(simulate('#000000', kind)).toEqual([0, 0, 0]);
      expect(simulate('#808080', kind)).toEqual([128, 128, 128]);
    }
  });

  it('takes red and green apart under deuteranopia', () => {
    // A deuteranope has no M cones, so red and green land on top of each
    // other. The simulated red must have lost its red-ness: the green channel
    // has to have risen to meet the red one.
    const [r, g] = simulate('#ff0000', 'deuteranopia');
    expect(Math.abs(r - g)).toBeLessThan(Math.max(r, g) * 0.2);
  });

  it('makes red darker for a protanope than for a deuteranope', () => {
    // A protanope's remaining cones barely respond to long wavelengths, so
    // the same red arrives much dimmer. That difference is the whole reason
    // the two deficiencies are modelled separately.
    const deutan = relativeLuminance({
      r: simulate('#ff0000', 'deuteranopia')[0],
      g: simulate('#ff0000', 'deuteranopia')[1],
      b: simulate('#ff0000', 'deuteranopia')[2],
    });
    const protan = relativeLuminance({
      r: simulate('#ff0000', 'protanopia')[0],
      g: simulate('#ff0000', 'protanopia')[1],
      b: simulate('#ff0000', 'protanopia')[2],
    });
    expect(protan).toBeLessThan(deutan);
  });

  it('turns blue towards teal under tritanopia', () => {
    // A tritanope has no S cones. Blue, which is almost pure S, has to pick
    // up green to stay visible at all.
    const [, g] = simulate('#0000ff', 'tritanopia');
    expect(g).toBeGreaterThan(64);
  });

  it("leaves the standard palette's blue and teal indistinguishable to a tritanope", () => {
    // The reason the safe palette exists. If this ever stops being true the
    // standard palette has become safe and the alternative is dead weight.
    const blue = STANDARD_PALETTE.find((c) => c.name === 'Blue');
    const teal = STANDARD_PALETTE.find((c) => c.name === 'Teal');
    expect(blue).toBeDefined();
    expect(teal).toBeDefined();
    expect(isDistinguishable(blue?.value ?? '', teal?.value ?? '', 'tritanopia')).toBe(false);
  });
});

describe('deltaE', () => {
  it('is zero for a colour against itself', () => {
    expect(deltaE({ l: 50, a: 10, b: -10 }, { l: 50, a: 10, b: -10 })).toBe(0);
  });

  it('is the straight-line distance in Lab', () => {
    // The 3-4-5 triangle: a difference of 3 in a and 4 in b is 5 overall.
    expect(deltaE({ l: 50, a: 0, b: 0 }, { l: 50, a: 3, b: 4 })).toBeCloseTo(5, 10);
    expect(deltaE({ l: 50, a: 0, b: 0 }, { l: 53, a: 0, b: 0 })).toBeCloseTo(3, 10);
  });
});

describe('contrastRatio', () => {
  it('is 21 for black on white', () => {
    // (1 + 0.05) / (0 + 0.05) — the WCAG formula's maximum.
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
  });

  it('is 1 for a colour against itself', () => {
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
  });

  it('does not care which colour comes first', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBe(contrastRatio('#000000', '#ffffff'));
  });

  it('treats an unreadable colour as no contrast rather than as a crash', () => {
    // A ratio that cannot be measured has not been shown to be readable, so
    // it must not slip through as a pass.
    expect(contrastRatio('#000000', 'not-a-colour')).toBe(0);
  });
});

describe('meetsAA', () => {
  it('needs 4.5 for normal text', () => {
    expect(AA_CONTRAST_NORMAL).toBe(4.5);
    expect(meetsAA(4.49)).toBe(false);
    expect(meetsAA(4.5)).toBe(true);
  });

  it('needs 3 for large text', () => {
    expect(AA_CONTRAST_LARGE).toBe(3);
    expect(meetsAA(2.99, true)).toBe(false);
    expect(meetsAA(3, true)).toBe(true);
  });

  it('treats a broken ratio as a failure', () => {
    expect(meetsAA(Number.NaN)).toBe(false);
  });
});

describe('the colourblind-safe palette', () => {
  it('has eight colours', () => {
    expect(COLORBLIND_SAFE_PALETTE).toHaveLength(8);
  });

  it('keeps every pair distinguishable under every deficiency', () => {
    // The central claim of feature 842. Every pair, every deficiency: a
    // palette that only mostly works is a palette that fails on the one page
    // where two marks of the confusable colours end up side by side.
    for (const kind of COLOUR_VISION_DEFICIENCIES) {
      for (let i = 0; i < COLORBLIND_SAFE_PALETTE.length; i++) {
        for (let j = i + 1; j < COLORBLIND_SAFE_PALETTE.length; j++) {
          const a = COLORBLIND_SAFE_PALETTE[i];
          const b = COLORBLIND_SAFE_PALETTE[j];
          expect(
            isDistinguishable(a.value, b.value, kind),
            `${a.name} and ${b.name} are indistinguishable under ${kind}`,
          ).toBe(true);
        }
      }
    }
  });

  it('keeps every pair distinguishable with room to spare', () => {
    // Not merely over the line: the threshold is 10 and the palette has to
    // clear it with a margin, so a later tweak to one colour cannot quietly
    // drop a pair below the bar.
    let smallest = Infinity;
    let pair = '';
    for (const kind of COLOUR_VISION_DEFICIENCIES) {
      for (let i = 0; i < COLORBLIND_SAFE_PALETTE.length; i++) {
        for (let j = i + 1; j < COLORBLIND_SAFE_PALETTE.length; j++) {
          const a = COLORBLIND_SAFE_PALETTE[i];
          const b = COLORBLIND_SAFE_PALETTE[j];
          const first = simulate(a.value, kind);
          const second = simulate(b.value, kind);
          const d = deltaE(rgbToLab(first), rgbToLab(second));
          if (d < smallest) {
            smallest = d;
            pair = `${a.name}/${b.name} under ${kind}`;
          }
        }
      }
    }
    expect(smallest, pair).toBeGreaterThan(HIGHLIGHT_MIN_DELTA_E * 1.5);
  });

  it('keeps the names and the order of the standard palette', () => {
    // A reader who learned "teal is the seventh swatch" must still find teal
    // in the seventh swatch of the safe palette.
    expect(COLORBLIND_SAFE_PALETTE.map((c) => c.name)).toEqual(STANDARD_PALETTE.map((c) => c.name));
  });

  it('is offered through paletteFor', () => {
    expect(paletteFor(true)).toBe(COLORBLIND_SAFE_PALETTE);
    expect(paletteFor(false)).toBe(STANDARD_PALETTE);
  });
});

describe('the standard palette', () => {
  it('mirrors the annotation module exactly', () => {
    // The two palettes live in different files because the annotation slice
    // owns its own. This is the pin that stops them drifting apart: the
    // annotation module is the source of truth, and a change there fails here
    // rather than quietly shipping two different "standard" palettes.
    expect(STANDARD_PALETTE.map((c) => ({ name: c.name, value: c.value }))).toEqual(
      HIGHLIGHT_COLORS.map((c) => ({ name: c.name, value: c.value })),
    );
  });
});
