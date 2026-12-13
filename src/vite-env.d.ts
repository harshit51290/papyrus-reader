/// <reference types="vite/client" />

/**
 * Ambient declarations for the non-JS imports this project uses.
 *
 * Vite's `?url` and `?raw` suffixes are resolved at build time and have no
 * TypeScript equivalent without this file.
 */

declare module '*?url' {
  const url: string;
  export default url;
}

declare module '*?raw' {
  const content: string;
  export default content;
}

declare module '*?worker' {
  const workerConstructor: {
    new (options?: { name?: string }): Worker;
  };
  export default workerConstructor;
}
