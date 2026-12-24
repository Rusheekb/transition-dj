/// <reference types="vite/client" />

interface ClaudeHot {
  snapshot?: (read: () => unknown) => void;
  ready?: (start: (data: unknown) => void) => void;
  data?: unknown;
}

interface Window {
  /** Present only when the app is embedded in a host that reloads it in place. */
  claude?: { hot?: ClaudeHot };
}
