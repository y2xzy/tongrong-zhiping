import React, { useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { ApiError, login, type AuthUser } from '../../lib/authClient';

interface LoginPageProps {
  onLoggedIn: (user: AuthUser) => void;
  notice?: string | null;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLoggedIn, notice }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [sharedDevice, setSharedDevice] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!username.trim() || !password) {
      setError('请输入账号和密码');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const user = await login(username.trim(), password, sharedDevice);
      onLoggedIn(user);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'NETWORK_ERROR') {
          setError('连不上服务，请检查这台电脑是否已启动童融智评服务');
        } else if (err.status === 401) {
          setError('账号或密码不对');
        } else {
          setError(err.message);
        }
      } else {
        setError('登录没有成功，请稍后再试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-[#FBF8F2] px-4 py-8 text-[#1C2B25]">
      <main className="w-full max-w-[400px]">
        <div className="surface-card rounded-2xl border border-[rgba(28,43,37,0.10)] bg-white p-6 shadow-sm sm:p-7">
          <div className="mb-6 flex flex-col items-center text-center">
            <img
              src="/brand-logo.png"
              alt="童融智评标志"
              width={384}
              height={272}
              className="h-20 w-auto select-none object-contain"
            />
            <h1 className="mt-3 text-xl font-bold text-[#1C2B25]">童融智评</h1>
            <p className="mt-1 text-sm text-[#53635C]">老师，欢迎回来</p>
          </div>

          {notice && (
            <div role="status" className="mb-4 rounded-xl border border-[#C96432]/25 bg-[#FCF0E8] px-3.5 py-2.5 text-[13.5px] text-[#8A4A24]">
              {notice}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label htmlFor="login-username" className="mb-1 block text-sm font-semibold text-[#53635C]">
                账号
              </label>
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="min-h-[48px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3.5 text-base text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="mb-1 block text-sm font-semibold text-[#53635C]">
                密码
              </label>
              <div className="relative flex items-center">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="min-h-[48px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white pl-3.5 pr-12 text-base text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none"
                />
                <button
                  type="button"
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-1.5 inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#53635C] hover:bg-[#F2EDE2]"
                >
                  {showPassword ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
                </button>
              </div>
            </div>

            {error && (
              <p role="alert" className="text-sm font-medium text-[#B91C1C]">
                {error}
              </p>
            )}

            <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-sm text-[#53635C]">
              <input
                type="checkbox"
                checked={sharedDevice}
                onChange={(e) => setSharedDevice(e.target.checked)}
                className="h-4 w-4 accent-[#2B6E57]"
              />
              这台是公共电脑（关闭浏览器后自动退出）
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#2B6E57] px-4 text-base font-semibold text-white transition-colors hover:bg-[#215744] disabled:opacity-70"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {submitting ? '正在登录…' : '登录'}
            </button>
          </form>

          <p className="mt-4 text-center text-xs text-[#72827B]">忘记密码请联系管理员帮您重置</p>

          <details className="mt-4 rounded-xl border border-[rgba(28,43,37,0.08)] bg-[#FBF8F2] px-3.5 py-2.5 text-[13px] text-[#53635C]">
            <summary className="cursor-pointer select-none font-medium text-[#1C2B25]">关于您的数据</summary>
            <ul className="mt-2 list-disc space-y-1 pl-4 leading-5">
              <li>您的记录保存在这台童融智评服务器上。</li>
              <li>只有您登录的账号能查看自己的记录；开发者账号只能看到账号和用量，看不到您写的孩子记录。</li>
              <li>您可以随时在设置里导出自己的数据；需要删除账号请联系管理员。</li>
            </ul>
          </details>
        </div>
      </main>
    </div>
  );
};