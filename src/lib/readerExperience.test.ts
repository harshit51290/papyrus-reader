/**
 * Tests for reader-facing policy and prompt construction (features 47, 672,
 * 681, 682, 696, 754, 875, 929 and 1021).
 *
 * The prompt tests check what is sent to a model, not what comes back: the
 * model-backed half is blocked, and a test that pretended otherwise would be
 * a claim this repository cannot support.
 */

import { describe, expect, it } from 'vitest';
import {
  clickableNodes,
  DEFAULT_PAGE_SHADOW,
  EXPLAIN_MODES,
  explainModeLabel,
  explainPrompt,
  jumpLabel,
  licenseAttribution,
  LICENSE_ENTRIES,
  NARRATOR_TONES,
  pageShadowClass,
  parsePageShadow,
  shouldPauseForBattery,
  TONE_PRESETS,
  tonePreset,
  titleBarText,
  type MindMapTarget,
} from '@/lib/readerExperience';

describe('page shadow toggle (feature 47)', () => {
  it('defaults to on and accepts a real boolean', () => {
    expect(parsePageShadow(null)).toEqual({ enabled: true });
    expect(parsePageShadow(false)).toEqual({ enabled: false });
    expect(parsePageShadow('false')).toEqual(DEFAULT_PAGE_SHADOW);
  });

  it('maps the setting to a class', () => {
    expect(pageShadowClass({ enabled: true })).toBe('page-shadow');
    expect(pageShadowClass({ enabled: false })).toBe('page-shadow-none');
  });
});

describe('explanation prompt construction (features 672, 681 and 682)', () => {
  it('offers exactly the three named modes', () => {
    expect(EXPLAIN_MODES).toEqual(['executive', 'eli5', 'expert']);
    expect(explainModeLabel('eli5')).toContain('5');
  });

  it('builds a complete prompt for each mode', () => {
    for (const mode of EXPLAIN_MODES) {
      const prompt = explainPrompt(mode, '  The tide is caused by the moon.  ');
      expect(prompt).toContain('The tide is caused by the moon.');
      expect(prompt).toContain('Passage:');
      expect(prompt!.length).toBeGreaterThan(80);
    }
  });

  it('keeps the modes distinct', () => {
    expect(explainPrompt('eli5', 'A')).not.toBe(explainPrompt('expert', 'A'));
    expect(explainPrompt('executive', 'A')).toContain('executive');
  });

  it('refuses an empty passage rather than sending a bare instruction', () => {
    expect(explainPrompt('eli5', '   ')).toBeNull();
  });
});

describe('mind map jump targets (feature 696)', () => {
  const nodes: MindMapTarget[] = [
    { id: 'a', label: 'Intro', page: 1 },
    { id: 'b', label: 'Broken', page: 0 },
    { id: '', label: 'No id', page: 3 },
    { id: 'c', label: 'Deep', page: 14 },
  ];

  it('keeps only nodes that can be jumped to', () => {
    expect(clickableNodes(nodes).map((node) => node.id)).toEqual(['a', 'c']);
    expect(jumpLabel(nodes[3])).toContain('page 14');
  });
});

describe('narrator tone presets (feature 754)', () => {
  it('offers three distinct presets inside a sane speed range', () => {
    expect(NARRATOR_TONES).toEqual(['neutral', 'news', 'story']);
    expect(tonePreset('story').speed).toBeLessThan(tonePreset('news').speed);
    expect(
      Object.values(TONE_PRESETS).every((preset) => preset.speed >= 0.5 && preset.speed <= 3),
    ).toBe(true);
  });

  it('labels the active tone', () => {
    expect(tonePreset('news').label).toContain('News');
  });
});

describe('battery-low auto-pause (feature 875)', () => {
  it('pauses only below the threshold while unplugged', () => {
    expect(shouldPauseForBattery(10, false)).toBe(true);
    expect(shouldPauseForBattery(10, true)).toBe(false);
    expect(shouldPauseForBattery(50, false)).toBe(false);
    expect(shouldPauseForBattery(null, false)).toBe(false);
  });

  it('clamps a nonsensical threshold', () => {
    expect(shouldPauseForBattery(50, false, 200)).toBe(true);
    expect(shouldPauseForBattery(50, false, -1)).toBe(false);
  });
});

describe('title bar information (feature 929)', () => {
  it('shows the page only when the document has pages', () => {
    expect(titleBarText({ title: 'Guide', page: 3, pageCount: 12 })).toBe('Guide — 3 / 12');
    expect(titleBarText({ title: 'Guide', page: 1, pageCount: 0 })).toBe('Guide');
    expect(titleBarText({ title: ' ', page: 1, pageCount: 4 })).toBe('Untitled — 1 / 4');
  });
});

describe('license attribution (feature 1021)', () => {
  it('names the components this reader actually uses', () => {
    const names = LICENSE_ENTRIES.map((entry) => entry.name);
    expect(names).toContain('Paradee 8M v1.2');
    expect(names).toContain('eSpeak NG');
    expect(names).toContain('Kokoro 82M');
  });

  it('renders a stable, readable list', () => {
    const lines = licenseAttribution();
    expect(lines).toHaveLength(LICENSE_ENTRIES.length);
    expect(lines[0]).toContain(' — ');
    expect(lines).toEqual([...lines].sort((a, b) => a.localeCompare(b)));
  });
});
