import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { LIFE_MODULE } from '@/config/chainModule';
import { cloudSyncAllBoundChildren, loadCloudAuth } from '@/config/cloudSync';
import { isLessonAreaUnlocked, lessonUnlockLeftMinutes } from '@/config/lessonGate';
import { COGNITION_MODULE, EXPRESSION_MODULE } from '@/config/lessonModules';
import { unlockParentArea } from '@/config/parentGate';
import { KidProvider, useKid } from './KidContext';
import { AppRuntimeBanner } from './components/AppRuntimeBanner';
import { ParentCornerBadge, ParentGateDialog } from './components/ParentGate';
import { MUSIC_CHAT_ID, PLAYGROUND_CHAT_ID, READING_CHAT_ID } from './kidRoutes';

const LESSON_PREFIXES = [EXPRESSION_MODULE.basePath, COGNITION_MODULE.basePath, LIFE_MODULE.basePath];

interface NavItem {
  to: string;
  label: string;
  emoji: string;
  end: boolean;
  activeCls: string;
  idleIconCls: string;
}

/** 顶栏只保留 4 个最高频核心入口，其余次级入口保留在首页卡片中，避免顶栏拥挤重复 */
const navItems: NavItem[] = [
  {
    to: '/',
    label: '首页',
    emoji: '🏠',
    end: true,
    activeCls: 'bg-gradient-to-r from-amber-400 to-orange-400 text-white shadow-sm',
    idleIconCls: 'bg-amber-50',
  },
  {
    to: `/chat/${PLAYGROUND_CHAT_ID}`,
    label: '游乐场',
    emoji: '🎪',
    end: false,
    activeCls: 'bg-gradient-to-r from-amber-400 to-rose-400 text-white shadow-sm',
    idleIconCls: 'bg-orange-50',
  },
  {
    to: `/chat/${MUSIC_CHAT_ID}`,
    label: '对唱屋',
    emoji: '🎵',
    end: false,
    activeCls: 'bg-gradient-to-r from-emerald-400 to-teal-500 text-white shadow-sm',
    idleIconCls: 'bg-emerald-50',
  },
  {
    to: `/chat/${READING_CHAT_ID}`,
    label: '读书角',
    emoji: '📚',
    end: false,
    activeCls: 'bg-gradient-to-r from-sky-400 to-blue-500 text-white shadow-sm',
    idleIconCls: 'bg-sky-50',
  },
];

function BadgeCelebration() {
  const { celebration, dismissCelebration } = useKid();

  useEffect(() => {
    if (!celebration.length) return;
    const timer = setTimeout(dismissCelebration, 4000);
    return () => clearTimeout(timer);
  }, [celebration, dismissCelebration]);

  if (!celebration.length) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="badge-celebration"
      className="pointer-events-none fixed right-4 top-20 z-40 flex min-h-16 items-center gap-3 rounded-3xl bg-white px-5 py-3 shadow-xl ring-4 ring-amber-200"
    >
      <span className="text-3xl" aria-hidden>{celebration[celebration.length - 1].emoji}</span>
      <span className="text-left">
        <span className="block text-sm text-amber-600">得到新徽章啦！</span>
        <span className="block text-lg font-bold text-slate-800">{celebration.map((b) => b.name).join('、')}</span>
      </span>
    </div>
  );
}

function TimeLimitOverlay() {
  const navigate = useNavigate();
  const { timeStatus, extendTodayTime } = useKid();
  const [gateAction, setGateAction] = useState<'extend' | 'parent' | null>(null);

  if (!timeStatus.enabled || !timeStatus.isExceeded) return null;

  const usedMinutes = Math.max(1, Math.round(timeStatus.usedSeconds / 60));

  return (
    <div
      data-testid="time-limit-overlay"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-y-auto bg-gradient-to-b from-[#1E2542] via-[#1A243D] to-[#13293D] p-5 text-center"
    >
      {/* 柔和月光光晕与星点，真正降低屏幕眩光 */}
      <span
        aria-hidden
        className="pointer-events-none fixed left-1/2 top-1/4 h-72 w-72 -translate-x-1/2 rounded-full bg-amber-300/15 blur-3xl"
      />
      <span aria-hidden className="pointer-events-none fixed left-[18%] top-[20%] text-lg text-amber-200/40">✦</span>
      <span aria-hidden className="pointer-events-none fixed right-[20%] top-[24%] text-sm text-sky-200/40">✦</span>
      <span aria-hidden className="pointer-events-none fixed bottom-[22%] left-[24%] text-xs text-amber-100/35">✦</span>
      <span aria-hidden className="pointer-events-none fixed bottom-[18%] right-[22%] text-base text-sky-200/35">✦</span>

      <div className="relative w-full max-w-lg rounded-[36px] border border-white/15 bg-white/10 p-6 text-white shadow-[0_24px_60px_-16px_rgba(0,0,0,0.55)] backdrop-blur-xl sm:p-8">
        <div className="mx-auto mb-4 flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-amber-300/25 to-indigo-400/20 text-5xl shadow-[0_0_40px_rgba(251,191,36,0.28)] ring-2 ring-amber-200/30">
          <span aria-hidden>🌙</span>
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-300/15 px-3.5 py-1 text-xs font-extrabold text-amber-200 ring-1 ring-amber-200/30">
          ✨ 今天已和小伙伴玩了 {usedMinutes} 分钟
        </span>

        <h2 className="mt-3 text-2xl font-black tracking-tight text-amber-50 sm:text-3xl">
          眼睛休息时间到啦
        </h2>
        <p className="mt-2 text-sm font-medium leading-relaxed text-slate-200/85 sm:text-base">
          小眼睛辛苦啦，离开屏幕放松一会儿，晚点再回来玩吧～
        </p>

        {/* 给孩子看的三步护眼小动作 */}
        <div className="mt-5 grid grid-cols-3 gap-2.5">
          {[
            { emoji: '🌳', title: '望望远处', desc: '看窗外 20 秒' },
            { emoji: '💧', title: '喝口温水', desc: '润润小嗓子' },
            { emoji: '🤸', title: '伸个懒腰', desc: '活动小肩膀' },
          ].map((tip) => (
            <div
              key={tip.title}
              className="flex flex-col items-center gap-1 rounded-2xl border border-white/10 bg-white/10 px-2 py-3"
            >
              <span className="text-2xl" aria-hidden>{tip.emoji}</span>
              <span className="text-xs font-extrabold text-amber-50 sm:text-sm">{tip.title}</span>
              <span className="text-[11px] text-slate-300/80">{tip.desc}</span>
            </div>
          ))}
        </div>

        {/* 家长操作区 */}
        <div className="mt-6 flex flex-col gap-2.5 border-t border-white/10 pt-5">
          <button
            type="button"
            data-testid="time-extend-btn"
            onClick={() => setGateAction('extend')}
            className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-400 text-base font-black text-white shadow-[0_5px_0_0_rgba(217,119,6,0.3),0_10px_22px_-6px_rgba(245,158,11,0.45)] transition hover:brightness-105 active:translate-y-0.5"
          >
            <span aria-hidden>⏰</span>
            <span>家长延长 15 分钟</span>
          </button>
          <button
            type="button"
            data-testid="time-parent-btn"
            onClick={() => setGateAction('parent')}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-white/15 bg-white/10 text-sm font-bold text-slate-200 transition hover:bg-white/15 active:scale-[0.99]"
          >
            <span aria-hidden>⚙️</span>
            <span>进入家长中心调整时长</span>
          </button>
        </div>
      </div>

      {gateAction && (
        <ParentGateDialog
          title={gateAction === 'extend' ? '延长使用时间' : '进入家长中心'}
          description={gateAction === 'extend' ? '请家长验证后为孩子延长 15 分钟使用时间。' : '请家长验证后调整每日护眼时长。'}
          onClose={() => setGateAction(null)}
          onSuccess={() => {
            const action = gateAction;
            setGateAction(null);
            if (action === 'extend') {
              extendTodayTime(15);
            } else {
              unlockParentArea();
              navigate('/parent');
            }
          }}
        />
      )}
    </div>
  );
}

function KidShell() {
  const { pathname } = useLocation();
  const { rewards, profile, timeStatus, voice, setVoicePrefs } = useKid();
  const showRemaining = timeStatus.enabled && !timeStatus.isExceeded && timeStatus.remainingSeconds <= 300;
  const remainingMinutes = Math.max(1, Math.ceil(timeStatus.remainingSeconds / 60));
  const lessonUnlocked = isLessonAreaUnlocked();
  const lessonLeft = lessonUnlocked ? lessonUnlockLeftMinutes() : 0;
  /** 带练区（语言表达 / 认知理解 / 生活小能手）自动切换为无干扰工作台画布，隐藏儿童娱乐顶栏 */
  const inLessonStudio = LESSON_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  /** 沉浸式房间（聊天室、绘本创作/阅读、游戏关卡）自带返回顶栏，收起主导航消除双顶栏 */
  const inImmersiveRoom =
    pathname.startsWith('/chat/') ||
    (pathname.startsWith('/books/') && pathname !== '/books') ||
    (pathname.startsWith('/games/') && pathname !== '/games');
  const hideMainHeader = inLessonStudio || inImmersiveRoom;

  return (
    <div
      className={`flex h-[100dvh] flex-col overflow-hidden text-slate-800 transition-colors duration-300 ${
        inLessonStudio
          ? 'bg-gradient-to-b from-slate-50 via-[#F8FAFC] to-sky-50/40'
          : 'bg-gradient-to-b from-[#FFFBF2] via-[#FFF6EC] to-[#EFF8FF]'
      }`}
      style={{ fontFamily: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif' }}
      data-age-band={profile.band}
      data-studio-mode={inLessonStudio ? 'lesson' : 'kid'}
    >
      {!hideMainHeader && (
        <header className="mx-auto flex w-full max-w-5xl shrink-0 items-center justify-between gap-3 px-4 pb-3 pt-[max(14px,env(safe-area-inset-top))]">
          <ParentCornerBadge />

          <nav className="flex min-w-0 flex-1 justify-center" aria-label="儿童导航">
            <div className="flex h-14 items-center gap-1.5 rounded-[22px] border border-amber-200/75 bg-white/95 px-2 shadow-[0_8px_24px_-12px_rgba(245,158,11,0.28)] backdrop-blur-md">
              {navItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  title={item.label}
                  className={({ isActive }) =>
                    `flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-2xl pl-2 pr-3.5 text-sm font-extrabold transition duration-200 sm:text-[15px] ${
                      isActive ? item.activeCls : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-base transition ${
                          isActive ? 'bg-white/25' : item.idleIconCls
                        }`}
                        aria-hidden
                      >
                        {item.emoji}
                      </span>
                      <span className={isActive ? 'inline' : 'hidden sm:inline'}>{item.label}</span>
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            {lessonUnlocked && (
              <NavLink
                to={EXPRESSION_MODULE.basePath}
                title={`带练区已解锁（剩 ${lessonLeft} 分钟），点此快速返回`}
                className="hidden h-14 shrink-0 items-center gap-1.5 rounded-[22px] border border-emerald-200/80 bg-emerald-50/90 px-3.5 text-xs font-extrabold text-emerald-700 shadow-sm transition hover:bg-emerald-100/80 lg:flex"
              >
                <span aria-hidden>👩‍🏫</span>
                <span>带练 · {lessonLeft}分</span>
              </NavLink>
            )}
            {showRemaining && (
              <div
                data-testid="time-remaining-pill"
                className="hidden h-14 shrink-0 items-center gap-1 rounded-[22px] border border-sky-200/80 bg-sky-50/90 px-3.5 text-xs font-extrabold text-sky-700 shadow-sm md:flex"
              >
                <span aria-hidden>⏳</span>
                <span>剩 {remainingMinutes} 分</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setVoicePrefs({ autoReadAloud: !voice.autoReadAloud })}
              aria-pressed={voice.autoReadAloud}
              aria-label={voice.autoReadAloud ? '关闭自动朗读' : '开启自动朗读'}
              title={voice.autoReadAloud ? '当前：自动朗读开启（点此静音）' : '当前：已静音（点此开启朗读）'}
              data-testid="global-voice-toggle"
              className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-[22px] border text-xl shadow-sm transition active:scale-95 ${
                voice.autoReadAloud
                  ? 'border-sky-200/80 bg-white/95 text-sky-600 hover:bg-sky-50'
                  : 'border-slate-200 bg-slate-100 text-slate-400 hover:bg-slate-200/80'
              }`}
            >
              <span aria-hidden>{voice.autoReadAloud ? '🔊' : '🔈'}</span>
            </button>
            <NavLink
              to="/stars"
              data-testid="star-total"
              aria-label={`我的星星 ${rewards.stars} 颗`}
              title="查看我的星星与徽章"
              className={({ isActive }) =>
                `flex h-14 shrink-0 items-center gap-2 rounded-[22px] border pl-2.5 pr-4 text-base font-black shadow-sm transition hover:-translate-y-0.5 active:translate-y-0.5 ${
                  isActive
                    ? 'border-amber-400 bg-gradient-to-r from-amber-400 to-yellow-400 text-white shadow-md shadow-amber-300/40'
                    : 'border-amber-200/80 bg-white/95 text-amber-600 hover:border-amber-300 hover:bg-amber-50/60'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={`flex h-8 w-8 items-center justify-center rounded-xl text-base ${
                      isActive ? 'bg-white/25' : 'bg-amber-50'
                    }`}
                    aria-hidden
                  >
                    ⭐
                  </span>
                  <span>{rewards.stars}</span>
                </>
              )}
            </NavLink>
          </div>
        </header>
      )}
      <main className={`flex min-h-0 flex-1 flex-col ${hideMainHeader ? 'pt-[max(10px,env(safe-area-inset-top))]' : ''}`}>
        <AppRuntimeBanner />
        <Outlet />
      </main>
      <BadgeCelebration />
      <TimeLimitOverlay />
    </div>
  );
}

export default function KidLayout() {
  useEffect(() => {
    const runQuietSync = () => {
      if (!loadCloudAuth()) return;
      void cloudSyncAllBoundChildren();
    };
    runQuietSync();
    window.addEventListener('online', runQuietSync);
    return () => window.removeEventListener('online', runQuietSync);
  }, []);

  return (
    <KidProvider>
      <KidShell />
    </KidProvider>
  );
}
