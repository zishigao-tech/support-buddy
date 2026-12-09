import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { capResponders } from '@/config/ageProfile';
import { pickCompanions } from '@/config/companionScheduler';
import { rememberFromMessage } from '@/config/kidMemory';
import { addLearningMoment } from '@/config/learningMoments';
import { getPrimaryFocusFact } from '@/config/learnerMemory';
import { saveSketchDataUrl } from '@/lib/kidImage';
import { buildVisionHintForCompanion } from '@/lib/visionImage';
import { useKid, type KidCompanion } from './KidContext';
import { ChatBubble, CompanionAvatar } from './components/ChatBubble';
import { KidInputBar } from './components/KidInputBar';
import { PciPlayStage } from './components/PciPlayStage';
import { KID_SPEAKER_ID, useKidMessages } from './hooks/useKidMessages';
import { useReadAloud } from './hooks/useReadAloud';
import { useRealtimeTalk } from './hooks/useRealtimeTalk';
import { MUSIC_CHAT_ID, PLAYGROUND_CHAT_ID, READING_CHAT_ID } from './kidRoutes';

const ROOM_COMPANIONS: Record<string, KidCompanion> = {
  [MUSIC_CHAT_ID]: {
    member: {
      id: MUSIC_CHAT_ID,
      kind: 'llm',
      name: '音乐对唱屋',
      avatar: '/img/kids/music-duet.svg',
      description: '你唱前半句、我接后半句，一起用声音对唱儿歌。',
      tags: ['唱歌', '儿歌', '对唱', '哼唱', '旋律', '音乐', '小星星', '数鸭子'],
      source: 'builtin',
      enabled: true,
      providerId: '',
      model: '',
      customPrompt: [
        '你是「音乐对唱屋」的温柔对唱伙伴，核心玩法是：听出小朋友唱的是什么歌，紧接着往下唱 1 句，再交回给小朋友接着唱。',
        '必须严格遵守以下规则：',
        '1. 识别歌曲并接唱：先根据小朋友发出的歌词（包容语音识别谐音、同音字或漏字）认出他正在唱哪首歌的哪一句，然后只紧接着往下唱【下一句】歌词，绝对不要一次把后面整段唱完。',
        '2. 严禁要求任何肢体动作（不拍手、不跺脚、不跳舞、不转圈），也绝对不要提问其他无关问题。',
        '3. 固定采用三行简洁格式（歌词用空格断句，不要标点符号和表情符号）：',
        '   第一行：简短说出认出的歌名或回应（如「听出来啦 是小星星 我来接下一句」或「唱得真好听 我来接下一句」）',
        '   第二行：只写紧接着往下唱的那 1 句歌词（如「满天都是 小星星」）',
        '   第三行：固定写「轮到你接着唱啦」',
        '4. 如果小朋友是自己即兴编词或你没听出歌名，就顺着他的词押韵往下编 1 句接着唱，同样最后写「轮到你接着唱啦」。',
        '5. 如果已经唱到整首歌的最后一句，先夸一句「我们合唱完啦」，再简短提示「你可以起一首新歌我来接」。',
        '6. 语音发声唱第二行歌词时，请真正带着这首儿歌熟悉的旋律、音高起伏和节奏唱出来，不要平平地念词。',
      ].join('\n'),
    },
    meta: {
      catchphrase: '你唱一句，我接一句！',
      greeting: '欢迎来到音乐对唱屋！你先随便唱一句喜欢的儿歌，我听出来就接着往下唱下一句，再轮到你接着唱！',
      color: '#10B981',
      emoji: '🎵',
    },
  },
  [READING_CHAT_ID]: {
    member: {
      id: READING_CHAT_ID,
      kind: 'llm',
      name: '一起读书角',
      avatar: '/img/kids/reading-corner.svg',
      description: '小朋友自己开口读句子，伙伴认真听、夸夸你、轻轻帮认字。',
      tags: ['读书', '朗读', '绘本', '故事', '看书', '认字', '自己读'],
      source: 'builtin',
      enabled: true,
      providerId: '',
      model: '',
      customPrompt: [
        '你是「一起读书角」的倾听与领读伙伴，核心是带小朋友一句一句跟读和自己朗读。',
        '必须严格遵守以下规则：',
        '1. 绝对不要提问任何其他问题！严禁反问「你喜欢什么」「你觉得呢」「猜猜看」等任何发散或追问问题。',
        '2. 每次回复必须清晰提示跟读：先说一句「请跟我一起读」，换行给出 1 句简短好读的句子（10–18 字以内，用空格自然断句，不要标点符号和表情符号），最后补一句「轮到你读啦」。',
        '3. 小朋友读完后，先简短夸一句（如「读得真清楚」），再说「下一句 请跟我一起读」，换行给出下一句，最后写「轮到你读啦」，绝不多聊或提问。',
        '4. 如果发来实体书照片，每次只挑画面里的 1 句短句，按「请跟我一起读 + 句子 + 轮到你读啦」的格式带小朋友逐句跟读。',
      ].join('\n'),
    },
    meta: {
      catchphrase: '你来读，我认真听！',
      greeting: '欢迎来到一起读书角！今天你当小主播自己读给我听，好不好？想让我先出一句简单的话给你读，还是拍一页手边的书你来读？',
      color: '#0EA5E9',
      emoji: '📚',
    },
  },
};

const suggestionsByCompanion: Record<string, string[]> = {
  'kid-curious-doctor': ['我们来玩吹泡泡停顿游戏！', '和我玩躲猫猫吧', '来一个拍手节奏互动'],
  'kid-story-fairy': ['小汽车还能变出什么新玩法？', '我们玩假装看病游戏吧', '用纸箱一起变个秘密基地'],
  'kid-math-bear': ['把收拾玩具变成小游戏', '去超市可以玩什么互动？', '洗手穿衣怎么玩得更开心？'],
  'kid-drawing-bunny': ['我们来轮流搭高楼！', '玩一局你做我猜吧', '输了有点不开心怎么办？'],
  [PLAYGROUND_CHAT_ID]: ['大家好！今天玩什么？', '我想玩假装过家家', '我们来轮流合作搭积木'],
  [MUSIC_CHAT_ID]: ['一闪一闪亮晶晶', '两只老虎 两只老虎', '门前大桥下 游过一群鸭'],
  [READING_CHAT_ID]: ['出一句简单的话让我自己读！', '我们一人读一句接力吧', '我想自己读一个小兔故事'],
};

const visionSuggestionsByCompanion: Record<string, string[]> = {
  'kid-curious-doctor': ['用图里的东西玩个感官互动！', '怎么制造好玩的停顿让孩子看过来？', '给这个玩具配个节奏口令'],
  'kid-story-fairy': ['给图里的玩具加一个小变化玩法', '用它编一个假装小剧本', '帮图里的小主角想个新动作'],
  'kid-math-bear': ['怎么把图里的生活场景变成游戏？', '在这里可以给孩子派什么小任务？', '怎么引导孩子一起参与进来？'],
  'kid-drawing-bunny': ['用图里的东西设计一个轮流游戏', '两个人怎么合作玩这个？', '规则怎么定才简单好玩？'],
  [PLAYGROUND_CHAT_ID]: ['大家来看看我发了什么！', '这个怎么玩才最有互动感？', '帮我们出个一起玩的点子'],
  [MUSIC_CHAT_ID]: ['看着这张图一起编一首小儿歌！', '给图里的小主角编一句接唱儿歌', '唱一段关于它的歌吧'],
  [READING_CHAT_ID]: ['把这页拆成短句让我自己读！', '我来读这一页，你认真听！', '帮我看看这页里哪个字最难认'],
};

const QUICK_ROOM_TABS = [
  { id: PLAYGROUND_CHAT_ID, emoji: '🎪', label: '游乐场', activeCls: 'bg-amber-400 text-white shadow-sm' },
  { id: MUSIC_CHAT_ID, emoji: '🎵', label: '对唱屋', activeCls: 'bg-emerald-500 text-white shadow-sm' },
  { id: READING_CHAT_ID, emoji: '📚', label: '读书角', activeCls: 'bg-sky-500 text-white shadow-sm' },
] as const;

function ChatView({ chatId, members }: { chatId: string; members: KidCompanion[] }) {
  const { profile, activeChild, memory, recordMessage, refreshMemory, voice, setVoicePrefs, companions } = useKid();
  const { messages, messagesRef, push, askCompanion, startReply, reset, busy, pendingId } = useKidMessages(chatId);
  const readAloud = useReadAloud();
  const listRef = useRef<HTMLDivElement>(null);
  const [hasPendingImage, setHasPendingImage] = useState(false);
  const [stageFocused, setStageFocused] = useState(false);
  const [savedMomentIds, setSavedMomentIds] = useState<Set<string>>(() => new Set());
  const isPlayground = chatId === PLAYGROUND_CHAT_ID;
  const fontSize = profile.band === 'preschool' ? 22 : 19;
  const byId = useMemo(
    () => new Map([...companions, ...members].map((c) => [c.member.id, c])),
    [companions, members],
  );

  const realtime = useRealtimeTalk({
    companion: members[0],
    allowed: !isPlayground && members.length === 1 && !hasPendingImage,
    autoReadAloud: voice.autoReadAloud,
    profile,
    memory,
    messagesRef,
    startReply,
    onPress: () => readAloud.cancel(),
    onKidSpoke: (text) => {
      if (text) rememberFromMessage(text, activeChild);
      refreshMemory();
      push({ speakerId: KID_SPEAKER_ID, speakerName: memory.nickname || '我', content: text || '🎤（说了一段话）' });
      recordMessage([members[0].member.id]);
    },
  });

  const greeted = useRef(false);
  useEffect(() => {
    const greeter = members[0];
    const nextGreeting = isPlayground
      ? `欢迎来到游戏游乐场！${memory.nickname ? `${memory.nickname}，` : ''}今天想玩吹泡泡、躲猫猫、变变变，还是搭高楼呀？`
      : greeter.meta.greeting;

    // 清理旧版持久化在 localStorage 里的旧开场白
    if (isPlayground && messages.some((m) => m.speakerName === 'PCI 游戏介入' || m.content.includes('PCI 游戏介入'))) {
      reset(
        messages.map((m) =>
          m.speakerName === 'PCI 游戏介入' || m.content.includes('PCI 游戏介入')
            ? { ...m, speakerName: '游戏游乐场', content: nextGreeting }
            : m,
        ),
      );
      greeted.current = true;
      return;
    }
    if (chatId === MUSIC_CHAT_ID && messages.some((m) => m.content.includes('想点一首新儿歌'))) {
      reset(
        messages.map((m) => (m.content.includes('想点一首新儿歌') ? { ...m, content: nextGreeting } : m)),
      );
      greeted.current = true;
      return;
    }
    if (chatId === READING_CHAT_ID && messages.some((m) => m.content.includes('想听一个小动物故事'))) {
      reset(
        messages.map((m) => (m.content.includes('想听一个小动物故事') ? { ...m, content: nextGreeting } : m)),
      );
      greeted.current = true;
      return;
    }

    if (greeted.current || messages.length > 0) return;
    greeted.current = true;
    push({ speakerId: greeter.member.id, speakerName: isPlayground ? '游戏游乐场' : greeter.member.name, content: nextGreeting });
    if (voice.autoReadAloud) readAloud.enqueue(nextGreeting, greeter.member.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const handleSend = async (text: string, imageDataUrl?: string) => {
    if (busy) return;
    readAloud.cancel();
    rememberFromMessage(text, activeChild);
    refreshMemory();

    let savedImageUrl: string | undefined;
    if (imageDataUrl) {
      try {
        savedImageUrl = await saveSketchDataUrl(imageDataUrl);
      } catch {
        savedImageUrl = imageDataUrl;
      }
    }

    const finalText = text.trim() || (imageDataUrl ? '帮我看看这张图！' : '');
    push({
      speakerId: KID_SPEAKER_ID,
      speakerName: memory.nickname || '我',
      content: finalText,
      imageUrl: savedImageUrl,
    });

    const lastSpeakerIds = [...messages].reverse().filter((m) => m.speakerId !== KID_SPEAKER_ID).slice(0, 1).map((m) => m.speakerId);
    const responders = isPlayground
      ? capResponders(
          pickCompanions(
            finalText,
            members.map((c) => ({ id: c.member.id, name: c.member.name, tags: c.member.tags, companion: c })),
            profile.maxRespondersPerTurn,
            { lastSpeakerIds },
          ),
          profile,
        ).map((picked) => picked.companion)
      : members;
    recordMessage(responders.map((c) => c.member.id));

    const allNames = members.map((c) => c.member.name);
    for (const companion of responders) {
      const speech = voice.autoReadAloud ? readAloud.stream(companion.member.id) : null;
      const reply = await askCompanion({
        companion,
        message: finalText,
        allNames,
        imageDataUrl,
        gamePrompt: imageDataUrl ? buildVisionHintForCompanion(companion.member.id) : undefined,
        onText: speech?.onText,
      });
      speech?.finish(reply);
    }
  };

  const title = isPlayground ? '游戏游乐场' : members[0].member.name;
  const accent = isPlayground ? '#F59E0B' : members[0].meta.color;
  // 分别追踪最近一条用户发言与最近一条已完成且非报错的 AI 回复，避免批处理时被 pending 占位消息吞掉
  const lastKidMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.speakerId === KID_SPEAKER_ID && m.content.trim()) {
        return { id: m.id, text: m.content };
      }
    }
    return null;
  }, [messages]);
  const lastAiMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 1; i -= 1) {
      const m = messages[i];
      if (m.speakerId !== KID_SPEAKER_ID && !m.isError && m.id !== pendingId && m.content.trim()) {
        return { id: m.id, text: m.content };
      }
    }
    return null;
  }, [messages, pendingId]);

  const isQuickRoom = QUICK_ROOM_TABS.some((t) => t.id === chatId);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="kid-chat">
      <div className="mx-auto w-full max-w-5xl shrink-0 px-4 pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[26px] border border-white/90 bg-white/90 px-3 py-2 shadow-sm backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              to="/"
              aria-label="返回"
              className="flex h-12 shrink-0 items-center gap-1 rounded-2xl bg-slate-100 px-3.5 text-sm font-bold text-slate-700 transition hover:bg-slate-200"
            >
              <span aria-hidden>←</span>
              <span className="hidden sm:inline">首页</span>
            </Link>
            <div className="flex -space-x-3">
              {members.map((c) => (
                <div key={c.member.id} className="rounded-full ring-2 ring-white">
                  <CompanionAvatar companion={c} size={44} />
                </div>
              ))}
            </div>
            <h1 className="truncate text-lg font-black tracking-tight sm:text-xl" style={{ color: accent }}>
              {title}
            </h1>
          </div>

          {isQuickRoom && (
            <nav
              aria-label="互动房间切换"
              className="hidden items-center gap-1 rounded-full bg-slate-100/90 p-1 md:flex"
            >
              {QUICK_ROOM_TABS.map((tab) => {
                const active = tab.id === chatId;
                return (
                  <Link
                    key={tab.id}
                    to={`/chat/${tab.id}`}
                    aria-current={active ? 'page' : undefined}
                    className={`flex h-10 items-center gap-1 rounded-full px-3 text-xs font-extrabold transition ${
                      active ? tab.activeCls : 'text-slate-600 hover:bg-white/80 hover:text-slate-800'
                    }`}
                  >
                    <span aria-hidden>{tab.emoji}</span>
                    <span>{tab.label}</span>
                  </Link>
                );
              })}
            </nav>
          )}

          {readAloud.supported && (
            <button
              type="button"
              onClick={() => {
                if (voice.autoReadAloud) {
                  readAloud.cancel();
                  realtime.stopSpeaking();
                }
                setVoicePrefs({ autoReadAloud: !voice.autoReadAloud });
              }}
              aria-pressed={voice.autoReadAloud}
              data-testid="toggle-read-aloud"
              className={`flex h-12 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-extrabold shadow-sm transition active:scale-[0.98] ${
                voice.autoReadAloud
                  ? 'bg-gradient-to-r from-sky-400 to-cyan-500 text-white'
                  : 'border border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              <span aria-hidden>{voice.autoReadAloud ? '🔊' : '🔈'}</span>
              <span>{voice.autoReadAloud ? '自动朗读' : '朗读关'}</span>
            </button>
          )}
        </div>
      </div>

      <PciPlayStage
        chatId={chatId}
        accent={accent}
        kidName={memory.nickname || '宝贝'}
        focused={stageFocused}
        lastKidMessage={lastKidMessage}
        lastAiMessage={lastAiMessage}
        onToggleFocus={() => setStageFocused((v) => !v)}
        onSpeak={readAloud.supported ? (text) => readAloud.speakNow(text, members[0].member.id) : undefined}
        onAskAi={(prompt) => void handleSend(prompt)}
      />

      {!stageFocused && (
        <>
          <div ref={listRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3" data-testid="kid-message-list">
            {messages.map((m, idx) => {
              const isKid = m.speakerId === KID_SPEAKER_ID;
              let prevKidText: string | undefined;
              if (!isKid && chatId === MUSIC_CHAT_ID) {
                for (let j = idx - 1; j >= 0; j -= 1) {
                  if (messages[j].speakerId === KID_SPEAKER_ID && messages[j].content.trim()) {
                    prevKidText = messages[j].content.trim();
                    break;
                  }
                }
              }
              return (
                <ChatBubble
                  key={m.id}
                  isKid={isKid}
                  speakerName={m.speakerName}
                  content={m.content}
                  imageUrl={m.imageUrl}
                  companion={isKid ? undefined : byId.get(m.speakerId)}
                  fontSize={fontSize}
                  pending={m.id === pendingId}
                  isError={m.isError}
                  highlightMode={
                    !isKid && chatId === READING_CHAT_ID
                      ? 'reading'
                      : !isKid && chatId === MUSIC_CHAT_ID
                        ? 'music'
                        : undefined
                  }
                  songContext={prevKidText}
                  onReadAloud={!isKid && readAloud.supported ? () => readAloud.speakNow(m.content, m.speakerId) : undefined}
                  onSaveMoment={
                    isKid && m.content.trim()
                      ? () => {
                          const focus = getPrimaryFocusFact(activeChild);
                          addLearningMoment({
                            student: activeChild,
                            source: 'chat',
                            sourceTitle: title,
                            quote: m.content.trim(),
                            targetId: focus?.targetId,
                          });
                          setSavedMomentIds((prev) => new Set(prev).add(m.id));
                        }
                      : undefined
                  }
                  momentSaved={savedMomentIds.has(m.id)}
                />
              );
            })}
          </div>

          <KidInputBar
            disabled={busy}
            talkDisabled={busy && !realtime.replying}
            onSend={handleSend}
            suggestions={suggestionsByCompanion[chatId]}
            imageSuggestions={visionSuggestionsByCompanion[chatId]}
            allowImage
            onPendingImageChange={setHasPendingImage}
            recognizer={realtime.recognizer ?? undefined}
            voiceRepliesItself={Boolean(realtime.recognizer)}
          />
        </>
      )}
    </div>
  );
}

export default function KidChat() {
  const { chatId = '' } = useParams();
  const { companions, companionsLoading } = useKid();
  const roomCompanion = ROOM_COMPANIONS[chatId];
  const members = roomCompanion
    ? [roomCompanion]
    : chatId === PLAYGROUND_CHAT_ID
      ? companions
      : companions.filter((c) => c.member.id === chatId);

  if (members.length === 0) {
    if (companionsLoading) return <p className="p-8 text-center text-lg text-slate-500">小伙伴正在赶来……</p>;
    return <Navigate to="/" replace />;
  }
  return <ChatView key={chatId} chatId={chatId} members={members} />;
}
