/** Tests for the phone breakpoint and touch-target arithmetic. */

import { describe, expect, it } from 'vitest';
import {
  COMPACT_BREAKPOINT,
  isCompactWidth,
  layoutForWidth,
  MIN_TOUCH_TARGET_PX,
  touchTargetSize,
} from '@/lib/mobileLayout';

describe('compact layout breakpoint', () => {
  it('treats phone widths as compact and the rest as wide', () => {
    expect(isCompactWidth(360)).toBe(true);
    expect(isCompactWidth(767)).toBe(true);
    expect(isCompactWidth(768)).toBe(false);
    expect(isCompactWidth(1280)).toBe(false);
    expect(COMPACT_BREAKPOINT).toBe(768);
  });

  it('rejects corrupt widths', () => {
    expect(isCompactWidth(0)).toBe(false);
    expect(isCompactWidth(-1)).toBe(false);
    expect(isCompactWidth(Number.NaN)).toBe(false);
  });
});

describe('window size classes', () => {
  it('uses the same breakpoints for small, medium and wide windows', () => {
    expect(layoutForWidth(540)).toBe('compact');
    expect(layoutForWidth(900)).toBe('medium');
    expect(layoutForWidth(1280)).toBe('wide');
    expect(layoutForWidth(Number.NaN)).toBe('compact');
  });
});

describe('touch targets', () => {
  it('raises small controls to the accessible minimum', () => {
    expect(touchTargetSize(24)).toBe(MIN_TOUCH_TARGET_PX);
    expect(touchTargetSize(48)).toBe(48);
    expect(touchTargetSize(Number.NaN)).toBe(MIN_TOUCH_TARGET_PX);
  });
});
