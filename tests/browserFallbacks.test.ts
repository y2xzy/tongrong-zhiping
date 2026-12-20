import { describe, expect, it } from 'vitest';
import { installBrowserFallbacks, uuidV4From } from '../web/src/lib/browserFallbacks';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** 模拟非安全来源：只有 getRandomValues，没有 randomUUID */
function insecureCrypto(): Crypto {
  return { getRandomValues: (array: Uint8Array) => globalThis.crypto.getRandomValues(array) } as unknown as Crypto;
}

/** 模拟非安全来源的 navigator：没有 clipboard */
function insecureNavigator(): Navigator {
  return { userAgent: 'probe' } as unknown as Navigator;
}

function fakeDocument(copyResult: boolean | 'throw') {
  const appended: unknown[] = [];
  const commands: string[] = [];
  const textarea: Record<string, unknown> = {
    value: '',
    setAttribute: () => undefined,
    style: {},
    select: () => undefined,
    setSelectionRange: () => undefined
  };
  const doc = {
    createElement: () => textarea,
    body: {
      appendChild: (el: unknown) => {
        appended.push(el);
      },
      removeChild: (el: unknown) => {
        appended.splice(appended.indexOf(el), 1);
      }
    },
    execCommand: (command: string) => {
      commands.push(command);
      if (copyResult === 'throw') throw new Error('blocked');
      return copyResult;
    }
  } as unknown as Document;
  return { doc, appended, commands, textarea };
}

describe('浏览器能力兜底（http 裸 IP 等非安全来源）', () => {
  it('uuidV4From：确定性的字节源下输出标准 v4 格式，版本位与变体位正确', () => {
    let next = 0;
    const sequential = (array: Uint8Array) => {
      for (let i = 0; i < array.length; i += 1) array[i] = next++;
      return array;
    };
    // 第 6 字节 0x06 被改成 0x46（版本 4），第 8 字节 0x08 被改成 0x88（RFC 变体）
    expect(uuidV4From(sequential)).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
  });

  it('uuidV4From：真实随机源下格式正确且 500 次不重复', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i += 1) {
      const id = uuidV4From((array) => globalThis.crypto.getRandomValues(array));
      expect(id).toMatch(UUID_V4);
      seen.add(id);
    }
    expect(seen.size).toBe(500);
  });

  it('installBrowserFallbacks：缺 randomUUID 时补上，补上的函数返回 v4', () => {
    const cryptoLike = insecureCrypto();
    expect(typeof cryptoLike.randomUUID).toBe('undefined');
    const installed = installBrowserFallbacks({ crypto: cryptoLike });
    expect(installed).toEqual(['crypto.randomUUID']);
    expect(typeof cryptoLike.randomUUID).toBe('function');
    expect(cryptoLike.randomUUID()).toMatch(UUID_V4);
    expect(cryptoLike.randomUUID()).not.toBe(cryptoLike.randomUUID());
  });

  it('installBrowserFallbacks：原生 randomUUID 已存在时不覆盖', () => {
    const native = () => 'native-id';
    const cryptoLike = { getRandomValues: globalThis.crypto.getRandomValues, randomUUID: native } as unknown as Crypto;
    expect(installBrowserFallbacks({ crypto: cryptoLike })).toEqual([]);
    expect(cryptoLike.randomUUID).toBe(native);
  });

  it('installBrowserFallbacks：连 getRandomValues 都没有时什么都不做，也不抛错', () => {
    const cryptoLike = {} as unknown as Crypto;
    expect(installBrowserFallbacks({ crypto: cryptoLike })).toEqual([]);
    expect('randomUUID' in cryptoLike).toBe(false);
  });

  it('installBrowserFallbacks：缺 navigator.clipboard 时补上 writeText，走旧式复制并在结束后移除临时文本框', async () => {
    const nav = insecureNavigator();
    const page = fakeDocument(true);
    const installed = installBrowserFallbacks({ navigator: nav, doc: page.doc });
    expect(installed).toEqual(['navigator.clipboard.writeText']);
    await expect(nav.clipboard.writeText('要复制的话术')).resolves.toBeUndefined();
    expect(page.commands).toEqual(['copy']);
    expect(page.textarea.value).toBe('要复制的话术');
    expect(page.appended).toHaveLength(0);
  });

  it('installBrowserFallbacks：旧式复制返回 false 或抛错时 writeText 拒绝（交给调用方原有的失败提示）', async () => {
    const refused = insecureNavigator();
    installBrowserFallbacks({ navigator: refused, doc: fakeDocument(false).doc });
    await expect(refused.clipboard.writeText('x')).rejects.toThrow('COPY_UNSUPPORTED');

    const blocked = insecureNavigator();
    installBrowserFallbacks({ navigator: blocked, doc: fakeDocument('throw').doc });
    await expect(blocked.clipboard.writeText('x')).rejects.toThrow('COPY_UNSUPPORTED');
  });

  it('installBrowserFallbacks：已有 clipboard 时不覆盖', () => {
    const native = { writeText: async () => undefined };
    const nav = { clipboard: native } as unknown as Navigator;
    expect(installBrowserFallbacks({ navigator: nav, doc: fakeDocument(true).doc })).toEqual([]);
    expect(nav.clipboard).toBe(native);
  });

  it('应用入口的默认调用：不传参数时不抛错，并返回补上的能力列表', () => {
    let installed: string[] = [];
    expect(() => {
      installed = installBrowserFallbacks();
    }).not.toThrow();
    expect(Array.isArray(installed)).toBe(true);
    // Node 自带 randomUUID，所以不会被补；没有 document，所以剪贴板也不会被补
    expect(installed).toEqual([]);
  });
});
