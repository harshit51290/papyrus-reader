/**
 * Presentation pointer tools (feature 937): which tool is active and the
 * overlay style it implies. The drawing surface stays in the reader; this is
 * the small state machine the toolbar and the overlay both read.
 */

/** The pointer a presenter can leave on the page. */
export type PointerTool = 'none' | 'laser' | 'spotlight';

export const POINTER_TOOLS: readonly PointerTool[] = ['none', 'laser', 'spotlight'];

/** The next tool in the cycle; `none` follows the last one. */
export function cyclePointerTool(tool: PointerTool): PointerTool {
  const index = POINTER_TOOLS.indexOf(tool);
  return POINTER_TOOLS[(index + 1) % POINTER_TOOLS.length];
}

/** A persisted value is trusted only when it names a real tool. */
export function parsePointerTool(value: unknown): PointerTool {
  return typeof value === 'string' && (POINTER_TOOLS as readonly string[]).includes(value)
    ? (value as PointerTool)
    : 'none';
}

/** The inline style the overlay applies at the pointer's page coordinates. */
export function pointerStyle(
  tool: PointerTool,
  x: number,
  y: number,
): { display: 'none' | 'block'; left: string; top: string; className: string } | null {
  if (tool === 'none') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return {
    display: 'block',
    left: `${Math.round(x)}px`,
    top: `${Math.round(y)}px`,
    className: tool === 'laser' ? 'pointer-laser' : 'pointer-spotlight',
  };
}
