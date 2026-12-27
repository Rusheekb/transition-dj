import { Component, type ReactNode } from 'react';

/** What stands in the place of something that cannot be shown. Without it the whole page would turn empty. */
export class Boundary extends Component<{ says: string; whole?: boolean; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={`page-loading ${this.props.whole ? 'page' : ''}`} role="alert">
        <p>{this.props.says} Your sets are safe.</p>
        <button type="button" className="button" onClick={() => window.location.reload()}>
          Load the page again
        </button>
      </div>
    );
  }
}
