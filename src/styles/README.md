# Stylesheets

A stylesheet here is imported by the component that owns it, not by
`src/index.css`. That keeps two agents working on the same area from editing
the same file, and it keeps a rule next to the thing that uses it.

## The rules

1. **Never put a rule in `@layer components` here.** Tailwind purges a class in
   a layer when a content scan cannot find it in the source. A class that is
   only ever assembled at runtime — a colour suffix, a mark type, a theme
   name — is invisible to that scan, so the rule would be dropped from a
   production build and the feature would look simply absent.

2. **Prefer a Tailwind utility and a semantic token over a custom rule.** The
   tokens (`bg-surface`, `text-muted-foreground`, `border-border`, `bg-elevated`,
   `text-accent`, `bg-muted`, `text-foreground`) already work across all eight
   themes. A raw hex value in a component breaks every theme at once and no
   test catches it.

3. **For a value that is only known at runtime, set a custom property inline.**
   A theme builder's accent colour, a reader's chosen font, a line's measured
   height. `style={{ '--reader-accent': value }}` on the element is the honest
   way to do this, and it needs no stylesheet at all.

4. **A class name in this directory must appear literally in a component.**
   `src/styles.test.ts` checks every stylesheet in this directory for classes
   declared in `@layer components` that no component references, and fails the
   build if it finds one.

## The tests

`src/styles.test.ts` is the guard. It reads `src/index.css` and every file in
this directory, and it fails when:

- a class in `@layer components` is not referenced from a component
- `.textLayer` or `.hiddenCanvasElement` sits inside a Tailwind layer
- the page-tint or rotation rules move inside a layer
- a mark's geometry is expressed in pixels rather than as a fraction of the page

Those are the failures that look like working features and behave wrongly.
