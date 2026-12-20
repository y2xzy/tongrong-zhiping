/**
 * 浏览器能力兜底。
 *
 * crypto.randomUUID 和 navigator.clipboard 只在“安全来源”下提供（https，或本机的 localhost）。
 * 线上目前以 http 裸 IP 访问，两者都是 undefined：助手开始执行计划时生成防重键会直接抛
 * “crypto.randomUUID is not a function”，各处“复制话术”也全部失败；本地 localhost 是安全来源，
 * 所以本地复现不出来。这里在应用入口补上等价实现。安全来源下原生实现已存在，不做任何覆盖。
 */

/** 用 getRandomValues 生成 UUID v4（getRandomValues 在任何来源下都可用）。不读写全局状态，便于测试。 */
export function uuidV4From(getRandomValues: (array: Uint8Array) => Uint8Array): string {
  const bytes = getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 旧式复制：临时文本框 + execCommand('copy')。必须发生在用户点击的事件链路里，否则浏览器会拒绝。 */
function legacyCopyText(text: string, doc: Document): boolean {
  const textarea = doc.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.opacity = '0';
  doc.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = doc.execCommand('copy');
  } catch {
    copied = false;
  }
  doc.body.removeChild(textarea);
  return copied;
}

export interface BrowserFallbackTargets {
  crypto?: Crypto;
  navigator?: Navigator;
  doc?: Document;
}

/** 缺什么补什么；返回本次补上的能力名，便于测试与排查。 */
export function installBrowserFallbacks(
  targets: BrowserFallbackTargets = {
    crypto: globalThis.crypto,
    navigator: globalThis.navigator,
    doc: globalThis.document
  }
): string[] {
  const installed: string[] = [];

  const source = targets.crypto;
  if (source && typeof source.randomUUID !== 'function' && typeof source.getRandomValues === 'function') {
    const randomUUID = () => uuidV4From((array) => source.getRandomValues(array));
    try {
      Object.defineProperty(source, 'randomUUID', { value: randomUUID, configurable: true, writable: true });
      installed.push('crypto.randomUUID');
    } catch {
      // 个别内核不允许给平台对象加属性：保持缺失，由调用方已有的错误处理兜住
    }
  }

  const nav = targets.navigator;
  const doc = targets.doc;
  if (nav && !nav.clipboard && doc) {
    const writeText = async (text: string) => {
      if (!legacyCopyText(text, doc)) throw new Error('COPY_UNSUPPORTED');
    };
    try {
      Object.defineProperty(nav, 'clipboard', { value: { writeText }, configurable: true });
      installed.push('navigator.clipboard.writeText');
    } catch {
      // 同上
    }
  }

  return installed;
}
