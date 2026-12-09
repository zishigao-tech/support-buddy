import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  checkChallengeAnswer,
  createArithmeticChallenge,
  hasParentPin,
  unlockParentArea,
  verifyParentPin,
} from '@/config/parentGate';
import { isLessonAreaUnlocked } from '@/config/lessonGate';

export const LONG_PRESS_MS = 1500;
/** 角标下的小字必须写「长按」，否则家长只会点一下，点了没反应就以为坏了 */
const BADGE_LABEL = '长按';

/** 长按到时间才触发；松手、移出、取消都会中断。pressing 用来画进度环 */
export function useLongPress(onComplete: () => void, ms: number = LONG_PRESS_MS) {
  const [pressing, setPressing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    setPressing(false);
  }, []);

  const start = useCallback(() => {
    setPressing(true);
    timer.current = setTimeout(() => {
      setPressing(false);
      onComplete();
    }, ms);
  }, [ms, onComplete]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return { pressing, start, cancel };
}

/** 长按进度环：按住时金色边框 1.5 秒内由小变大 */
export function LongPressRing({ pressing, className = 'rounded-2xl' }: { pressing: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute inset-0 border-4 border-amber-400 ${className}`}
      style={{
        opacity: pressing ? 1 : 0,
        transform: pressing ? 'scale(1)' : 'scale(0.6)',
        transition: pressing ? `all ${LONG_PRESS_MS}ms linear` : 'all 150ms ease-out',
      }}
    />
  );
}

/** 左上角的彩虹角标：长按 1.5 秒弹出家长验证，防止孩子误触，验证通过后进入家长中心 */
export function ParentCornerBadge() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { pressing, start, cancel } = useLongPress(() => setOpen(true));

  return (
    <>
      <button
        type="button"
        aria-label="家长中心（长按 1.5 秒进入）"
        title="长按 1.5 秒进入家长中心"
        data-testid="parent-corner"
        className="relative flex h-14 w-14 shrink-0 select-none flex-col items-center justify-center gap-0.5 rounded-[22px] border border-amber-200/75 bg-white/90 shadow-sm backdrop-blur-md transition hover:bg-white"
        style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={start}
        onPointerUp={cancel}
        onPointerLeave={cancel}
        onPointerCancel={cancel}
        onKeyDown={(e) => {
          // 键盘用户没有「按住」，回车/空格直接弹验证，安全边界仍由验证把守
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span aria-hidden className="text-2xl leading-none">🌈</span>
        <span className="text-[10px] font-bold leading-none text-slate-400">{pressing ? '别松手' : BADGE_LABEL}</span>
        <LongPressRing pressing={pressing} className="rounded-[22px]" />
      </button>
      {open && (
        <ParentGateDialog
          onClose={() => setOpen(false)}
          onSuccess={() => {
            unlockParentArea();
            setOpen(false);
            navigate('/parent');
          }}
        />
      )}
    </>
  );
}

interface ParentGateDialogProps {
  onClose: () => void;
  onSuccess?: () => void;
  title?: string;
  description?: string;
}

export function ParentGateDialog({ onClose, onSuccess, title, description }: ParentGateDialogProps) {
  const navigate = useNavigate();
  const [pinMode] = useState(() => hasParentPin());
  const [challenge, setChallenge] = useState(() => createArithmeticChallenge());
  const [answer, setAnswer] = useState('');
  const [wrong, setWrong] = useState(false);

  const pass = () => {
    if (onSuccess) {
      onSuccess();
      return;
    }
    unlockParentArea();
    navigate('/parent');
  };

  const submit = () => {
    if (pinMode) {
      if (verifyParentPin(answer)) {
        pass();
        return;
      }
      setWrong(true);
      setAnswer('');
      return;
    }
    if (checkChallengeAnswer(challenge, answer)) {
      pass();
      return;
    }
    setWrong(true);
    setAnswer('');
    setChallenge(createArithmeticChallenge());
  };

  const heading = title || (pinMode ? '家长密码验证' : '家长验证');
  const subtitle = description || (pinMode ? '请输入 4 位家长密码进入家长中心。' : '请家长回答下面的算术题，进入家长中心。');

  const dialog = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-6 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="parent-gate-title"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div
        className="w-full max-w-sm rounded-[32px] border border-slate-200/80 bg-white p-6 text-center shadow-[0_24px_60px_-16px_rgba(15,23,42,0.35)] sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-100 to-orange-100 text-2xl shadow-sm ring-1 ring-amber-200/80" aria-hidden>
          {pinMode ? '🔐' : '🛡️'}
        </div>
        <h2 id="parent-gate-title" className="text-xl font-black tracking-tight text-slate-800">
          {heading}
        </h2>
        <p className="mt-1.5 text-sm font-medium leading-relaxed text-slate-500">{subtitle}</p>

        {!pinMode && (
          <div className="mt-5 flex items-center justify-between gap-2 rounded-2xl border border-amber-200/80 bg-gradient-to-br from-amber-50/90 to-orange-50/60 px-4 py-3.5">
            <span className="w-12 shrink-0" aria-hidden />
            <p
              className="flex-1 text-center text-3xl font-black tracking-wide text-slate-800"
              data-testid="parent-question"
            >
              {challenge.question}
            </p>
            <button
              type="button"
              onClick={() => {
                setChallenge(createArithmeticChallenge());
                setAnswer('');
                setWrong(false);
              }}
              aria-label="换一道题"
              title="换一道题"
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/80 text-base text-amber-700 shadow-sm ring-1 ring-amber-200/70 transition hover:bg-white active:scale-95"
            >
              🔄
            </button>
          </div>
        )}

        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            autoFocus
            type={pinMode ? 'password' : 'text'}
            inputMode="numeric"
            maxLength={pinMode ? 4 : undefined}
            placeholder={pinMode ? '请输入 4 位密码' : '输入算术答案'}
            aria-label={pinMode ? '家长密码' : '答案'}
            data-testid={pinMode ? 'parent-pin-input' : 'parent-answer'}
            value={answer}
            onChange={(e) => {
              setAnswer(e.target.value);
              setWrong(false);
            }}
            className={`h-14 w-full rounded-2xl border-2 px-4 text-center text-2xl font-bold tracking-widest outline-none transition placeholder:text-base placeholder:font-medium placeholder:tracking-normal placeholder:text-slate-400 ${
              wrong
                ? 'border-rose-300 bg-rose-50/50 text-rose-700 focus:border-rose-400 focus:ring-4 focus:ring-rose-100'
                : 'border-slate-200 bg-slate-50/50 text-slate-800 focus:border-amber-400 focus:bg-white focus:ring-4 focus:ring-amber-100'
            }`}
          />
          {wrong && (
            <p className="mt-2.5 rounded-xl bg-rose-50 px-3 py-1.5 text-center text-xs font-bold text-rose-600 ring-1 ring-rose-200/70">
              {pinMode ? '密码不对，请再试一次。' : '答案不对，已为你换了一道新题再试试。'}
            </p>
          )}
          <div className="mt-5 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={onClose}
              className="h-12 rounded-2xl border border-slate-200 bg-slate-50 text-base font-bold text-slate-600 transition hover:bg-slate-100 active:scale-[0.99]"
            >
              取消
            </button>
            <button
              type="submit"
              className="h-12 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-400 text-base font-extrabold text-white shadow-[0_4px_0_0_rgba(217,119,6,0.28)] transition hover:brightness-105 active:translate-y-0.5"
            >
              确定
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  // 挂到 body，避免嵌套在带 hover:transform / overflow-hidden 的卡片里触发 fixed 包含块反复切换闪烁
  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
}

/**
 * 课堂入口守卫：没解锁就把人退回首页。
 * 路由层面兜底，避免通过历史返回、内部链接或手写路径绕过首页那张卡片。
 */
export function LessonGuard({ children }: { children: ReactNode }) {
  if (!isLessonAreaUnlocked()) return <Navigate to="/" replace />;
  return <>{children}</>;
}
