/**
 * Lets a browser translate this page while it is in use.
 *
 * Chrome and Edge take every text out of the page and put a <font> element with
 * the translation in its place. React knows nothing of that: it goes on writing
 * into texts that nobody sees, and when it wants to take one away that is not
 * where it was, it gives up and the page turns empty. So before React touches
 * such a text, the text is put back where it was, and the browser translates it
 * once more. See https://github.com/facebook/react/issues/11538
 */
export function bearTranslation(root: Node): void {
  const instead = new WeakMap<Node, Element>();
  const isFont = (node: Node | null | undefined): node is Element => node?.nodeName === 'FONT';

  new MutationObserver((changes) => {
    for (const { removedNodes, addedNodes, previousSibling, nextSibling } of changes) {
      const [text] = removedNodes;
      const font = [addedNodes[0], previousSibling, nextSibling].find(isFont);
      if (removedNodes.length === 1 && text.nodeType === Node.TEXT_NODE && font) instead.set(text, font);
    }
  }).observe(root, { childList: true, subtree: true });

  const putBack = (node: Node | null) => {
    const font = node && instead.get(node);
    if (!font) return;
    instead.delete(node);
    if (font.isConnected) font.replaceWith(node);
  };

  const { insertBefore, removeChild, appendChild } = Node.prototype;
  Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, before: Node | null): T {
    putBack(node);
    putBack(before);
    return insertBefore.call(this, node, before?.parentNode === this ? before : null) as T;
  };
  Node.prototype.appendChild = function <T extends Node>(this: Node, node: T): T {
    putBack(node);
    return appendChild.call(this, node) as T;
  };
  Node.prototype.removeChild = function <T extends Node>(this: Node, node: T): T {
    putBack(node);
    return node.parentNode === this ? (removeChild.call(this, node) as T) : node;
  };
  const value = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue')!;
  Object.defineProperty(Node.prototype, 'nodeValue', {
    ...value,
    set(this: Node, text: string | null) {
      putBack(this);
      value.set!.call(this, text);
    },
  });
}
