/**
 * A last line of defence around the whole app: a render error must not leave
 * the reader with a blank window and no way to recover. The fallback shows
 * what happened in plain language and offers a reload; it never uploads the
 * error or the reader's documents.
 */

import React from 'react';

interface Props {
  readonly children: React.ReactNode;
}

interface State {
  readonly error: Error | null;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // The Rust file logger captures console output on desktop; in the browser
    // this is still the one trace a developer can ask the reader to send.
    console.error('Papyrus Reader hit a render error', error, info.componentStack);
  }

  private reload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <div
        role="alert"
        className="flex h-screen supports-[height:100dvh]:h-[100dvh] flex-col items-center justify-center gap-4 bg-background p-6 text-center text-foreground"
      >
        <h1 className="text-xl font-semibold">The reader stopped unexpectedly</h1>
        <p className="max-w-lg text-sm text-muted-foreground">
          Your documents are safe. Reload to keep reading. If this happens again, open Settings →
          System and copy an issue report.
        </p>
        <pre className="max-w-lg overflow-auto rounded-md border border-border bg-surface p-3 text-left text-xs">
          {error.message}
        </pre>
        <button
          type="button"
          onClick={this.reload}
          className="min-h-[44px] rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-foreground"
        >
          Reload the reader
        </button>
      </div>
    );
  }
}

export default ErrorBoundary;
