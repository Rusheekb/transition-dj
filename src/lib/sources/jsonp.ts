/**
 * Reading JSON from a service that does not allow cross-origin requests but
 * does offer JSONP, where the reply is a script that calls a function.
 *
 * Running another company's script in this page would let it read everything
 * here, so it runs inside a sandboxed frame with no access to the page. The
 * frame is given one address to load and passes back text, which is parsed as
 * data. It never learns this page's address or anything about the set.
 */
const FRAME = (host: string) =>
  '<!doctype html><base href="about:blank"><meta name="referrer" content="no-referrer">' +
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-t1' ${host}">` +
  '<script nonce="t1">onmessage=function(e){if(e.source!==parent)return;var p=e.ports[0],s=document.createElement("script");' +
  'window.reply=function(d){p.postMessage(JSON.stringify(d))};s.onerror=function(){p.postMessage("")};s.src=e.data;document.head.append(s)};' +
  'parent.postMessage("ready","*")</script>';

/** The `callback` parameter is added here; `url` must not contain one. */
export function sandboxedJsonp(url: string, timeoutMs = 10000, signal?: AbortSignal): Promise<unknown> {
  const target = new URL(url);
  target.searchParams.set('callback', 'reply');
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.hidden = true;
    frame.srcdoc = FRAME(target.origin);
    const channel = new MessageChannel();
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window.removeEventListener('message', onReady);
      signal?.removeEventListener('abort', onAbort);
      channel.port1.close();
      frame.remove();
      settle();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('timed out'))), timeoutMs);
    const onAbort = () => finish(() => reject(signal!.reason));
    const onReady = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.data !== 'ready') return;
      window.removeEventListener('message', onReady);
      frame.contentWindow!.postMessage(target.href, '*', [channel.port2]);
    };
    channel.port1.onmessage = (e: MessageEvent<unknown>) => {
      let data: unknown;
      try {
        data = JSON.parse(String(e.data));
      } catch {
        return finish(() => reject(new Error('no answer')));
      }
      finish(() => resolve(data));
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort);
    window.addEventListener('message', onReady);
    document.body.append(frame);
  });
}
