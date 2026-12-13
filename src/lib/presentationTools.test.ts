/** Tests for the presentation pointer state machine (feature 937). */

import { describe, expect, it } from 'vitest';
import {
  cyclePointerTool,
  parsePointerTool,
  POINTER_TOOLS,
  pointerStyle,
} from '@/lib/presentationTools';

describe('presentation pointer tools (feature 937)', () => {
  it('cycles through the three tools and back to none', () => {
    expect(cyclePointerTool('none')).toBe('laser');
    expect(cyclePointerTool('laser')).toBe('spotlight');
    expect(cyclePointerTool('spotlight')).toBe('none');
    expect(POINTER_TOOLS).toHaveLength(3);
  });

  it('trusts only persisted values that name a real tool', () => {
    expect(parsePointerTool('laser')).toBe('laser');
    expect(parsePointerTool('pen')).toBe('none');
    expect(parsePointerTool(null)).toBe('none');
  });

  it('produces an overlay style only for an active tool at real coordinates', () => {
    expect(pointerStyle('none', 10, 20)).toBeNull();
    expect(pointerStyle('laser', 10.4, 20.6)).toEqual({
      display: 'block',
      left: '10px',
      top: '21px',
      className: 'pointer-laser',
    });
    expect(pointerStyle('spotlight', 1, 2)?.className).toBe('pointer-spotlight');
    expect(pointerStyle('laser', Number.NaN, 2)).toBeNull();
  });
});
