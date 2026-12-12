import type { DeliveryCardData } from '@/config/deliveryCard';
import {
  CONTENT_W,
  FONT_SANS,
  OUTER_PAD,
  SCORE_COLORS,
  STABILITY_COLORS,
  THEME_PALETTES,
  drawWrappedText,
  fillRoundRect,
  measureAndDrawPill,
  renderMeasuredCanvas,
  roundRectPath,
  scoreColorKey,
  wrapTextLines,
} from './canvasPrimitives';

function layoutAndDraw(ctx: CanvasRenderingContext2D, data: DeliveryCardData, draw: boolean): number {
  const pal = THEME_PALETTES[data.theme];
  const cardPad = 36;
  const innerW = CONTENT_W - cardPad * 2;
  let y = OUTER_PAD;

  // -------------------------------------------------------------------------
  // 1. 顶部主题横幅
  // -------------------------------------------------------------------------
  {
    const headerFont = `800 44px ${FONT_SANS}`;
    const subFont = `600 24px ${FONT_SANS}`;
    const pillFont = `700 21px ${FONT_SANS}`;

    const pills = [
      data.header.moduleTitle,
      `第 ${data.header.sessionNo} 课时`,
      `${data.header.by}带练`,
      ...(data.header.settingLabel ? [data.header.settingLabel] : []),
      ...(data.header.signature ? [`带练：${data.header.signature}`] : []),
    ];

    // 计算标签换行
    let px = OUTER_PAD + cardPad;
    let pillRows = 1;
    for (const p of pills) {
      const pw = measureAndDrawPill(ctx, 0, 0, p, {
        font: pillFont,
        bg: 'rgba(255,255,255,0.2)',
        color: '#FFFFFF',
        padX: 16,
        height: 38,
        draw: false,
      });
      if (px + pw > OUTER_PAD + CONTENT_W - cardPad && px > OUTER_PAD + cardPad) {
        pillRows += 1;
        px = OUTER_PAD + cardPad;
      }
      px += pw + 12;
    }

    const titleLines = wrapTextLines(ctx, `${data.header.student} · 课后交付单`, innerW - 190, headerFont);
    const bannerH = 34 + pillRows * 48 + titleLines.length * 56 + 44;

    if (draw) {
      const grad = ctx.createLinearGradient(OUTER_PAD, y, OUTER_PAD + CONTENT_W, y + bannerH);
      grad.addColorStop(0, pal.accent);
      grad.addColorStop(1, pal.deep);
      fillRoundRect(ctx, OUTER_PAD, y, CONTENT_W, bannerH, 28, grad);
    }

    let cy = y + 32;
    px = OUTER_PAD + cardPad;
    for (const p of pills) {
      const pw = measureAndDrawPill(ctx, px, cy, p, {
        font: pillFont,
        bg: 'rgba(255,255,255,0.22)',
        color: '#FFFFFF',
        padX: 16,
        height: 38,
        draw: false,
      });
      if (px + pw > OUTER_PAD + CONTENT_W - cardPad && px > OUTER_PAD + cardPad) {
        cy += 48;
        px = OUTER_PAD + cardPad;
      }
      measureAndDrawPill(ctx, px, cy, p, {
        font: pillFont,
        bg: 'rgba(255,255,255,0.22)',
        color: '#FFFFFF',
        padX: 16,
        height: 38,
        draw,
      });
      px += pw + 12;
    }

    cy += 56;
    drawWrappedText(ctx, titleLines, OUTER_PAD + cardPad, cy, 56, headerFont, '#FFFFFF', draw);
    if (draw) {
      ctx.font = subFont;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'right';
      ctx.fillText(data.header.date, OUTER_PAD + CONTENT_W - cardPad, cy + 12);
      ctx.textAlign = 'left';
    }

    y += bannerH + 24;
  }

  // -------------------------------------------------------------------------
  // 2. 核心结论卡（目标 + 得分 + 独立率 + 稳态 + 教具 + 走势）
  // -------------------------------------------------------------------------
  {
    const titleFont = `800 34px ${FONT_SANS}`;
    const bodyFont = `600 22px ${FONT_SANS}`;
    const pillFont = `800 23px ${FONT_SANS}`;
    const smallFont = `700 20px ${FONT_SANS}`;

    const targetHeading = `${data.header.targetId} ${data.header.targetName}`;
    const headingLines = wrapTextLines(ctx, targetHeading, innerW, titleFont);
    const matLines = data.materialsLine
      ? wrapTextLines(ctx, `🧰 本次教具 / 准备：${data.materialsLine}`, innerW, bodyFont)
      : [];

    const hasDots = data.scoreCard.historyDots.length > 0;
    const cardH =
      32 +
      headingLines.length * 46 +
      16 +
      48 +
      (matLines.length > 0 ? 18 + matLines.length * 32 : 0) +
      (hasDots ? 24 + 92 : 0) +
      30;

    if (draw) {
      fillRoundRect(ctx, OUTER_PAD, y, CONTENT_W, cardH, 28, '#FFFFFF', '#E2E8F0', 1.5);
    }

    let cy = y + 32;
    cy += drawWrappedText(ctx, headingLines, OUTER_PAD + cardPad, cy, 46, titleFont, '#0F172A', draw);
    cy += 16;

    // 徽章行：得分 + 独立率 + 稳态
    let bx = OUTER_PAD + cardPad;
    const scStyle = SCORE_COLORS[scoreColorKey(data.scoreCard.score)];
    bx +=
      measureAndDrawPill(ctx, bx, cy, data.scoreCard.scoreLabel, {
        font: pillFont,
        bg: scStyle.bg,
        color: scStyle.text,
        border: scStyle.border,
        padX: 20,
        height: 46,
        draw,
      }) + 12;

    if (data.scoreCard.independentPct !== null) {
      bx +=
        measureAndDrawPill(ctx, bx, cy, `独立率 ${data.scoreCard.independentPct}%`, {
          font: pillFont,
          bg: pal.soft,
          color: pal.deep,
          border: pal.border,
          padX: 20,
          height: 46,
          draw,
        }) + 12;
    }

    const stabStyle = STABILITY_COLORS[data.scoreCard.stabilityStatus];
    measureAndDrawPill(ctx, bx, cy, data.scoreCard.stabilityLabel, {
      font: pillFont,
      bg: stabStyle.bg,
      color: stabStyle.text,
      border: stabStyle.border,
      padX: 20,
      height: 46,
      draw,
    });
    cy += 46;

    if (matLines.length > 0) {
      cy += 18;
      cy += drawWrappedText(ctx, matLines, OUTER_PAD + cardPad, cy, 32, bodyFont, '#475569', draw);
    }

    if (hasDots) {
      cy += 22;
      if (draw) {
        fillRoundRect(ctx, OUTER_PAD + cardPad, cy, innerW, 92, 18, '#F8FAFC', '#E2E8F0', 1);
        ctx.font = smallFont;
        ctx.fillStyle = '#475569';
        ctx.textBaseline = 'top';
        const trendText = data.scoreCard.trendLabel ? `走势：${data.scoreCard.trendLabel}` : '近期课时走势';
        ctx.fillText(trendText, OUTER_PAD + cardPad + 18, cy + 12);

        let dx = OUTER_PAD + cardPad + 18;
        for (const d of data.scoreCard.historyDots) {
          const c = SCORE_COLORS[scoreColorKey(d.score)];
          fillRoundRect(ctx, dx, cy + 44, 96, 36, 10, c.bg, c.border, 1.2);
          ctx.font = `800 18px ${FONT_SANS}`;
          ctx.fillStyle = c.text;
          ctx.textBaseline = 'middle';
          const scoreStr = d.score === null ? '—' : `${d.score}分`;
          const subStr = d.by === '家长' ? '家' : '师';
          ctx.fillText(`第${d.sessionNo}·${subStr} ${scoreStr}`, dx + 8, cy + 62);
          dx += 106;
          if (dx + 96 > OUTER_PAD + cardPad + innerW - 12) break;
        }
      }
    }

    y += cardH + 24;
  }

  // -------------------------------------------------------------------------
  // 3. 进度可视化卡（DTT 占比条 OR 链式步骤 + 能力前沿）
  // -------------------------------------------------------------------------
  {
    const secFont = `800 26px ${FONT_SANS}`;
    const smallFont = `700 20px ${FONT_SANS}`;
    const subFont = `600 20px ${FONT_SANS}`;

    if (data.visual.kind === 'dtt') {
      const v = data.visual;
      const titleText = `试次表现拆解（共 ${v.total} 试次${v.skipped > 0 ? ` · 跳过 ${v.skipped} 题不计分` : ''}）`;
      const barX = OUTER_PAD + cardPad;
      const barW = innerW;
      const trialAskFont = `600 20px ${FONT_SANS}`;
      const trialPillFont = `800 17px ${FONT_SANS}`;
      const trialPalette: Record<string, { bg: string; border: string; text: string }> = {
        independent: { bg: '#ECFDF5', border: '#A7F3D0', text: '#047857' },
        verbal: { bg: '#FFFBEB', border: '#FDE68A', text: '#B45309' },
        model: { bg: '#FFF7ED', border: '#FED7AA', text: '#C2410C' },
        physical: { bg: '#FEF2F2', border: '#FECACA', text: '#B91C1C' },
        failed: { bg: '#FFF1F2', border: '#FDA4AF', text: '#BE123C' },
        skipped: { bg: '#F1F5F9', border: '#CBD5E1', text: '#64748B' },
        pending: { bg: '#F8FAFC', border: '#CBD5E1', text: '#64748B' },
      };

      const trialLayouts = v.trials.map((t, idx) => {
        const pillWidths = t.results.map((r) =>
          measureAndDrawPill(ctx, 0, 0, r.label, {
            font: trialPillFont,
            bg: '#FFFFFF',
            color: '#0F172A',
            padX: 12,
            height: 30,
            draw: false,
          }),
        );
        const pillsW = pillWidths.reduce((s, w) => s + w, 0) + Math.max(0, pillWidths.length - 1) * 6;
        const textW = Math.max(260, innerW - 32 - pillsW - 16);
        const askLines = wrapTextLines(ctx, `${idx + 1}. ${t.ask}`, textW, trialAskFont);
        const rowH = Math.max(48, 22 + askLines.length * 29);
        return { trial: t, pillWidths, pillsW, askLines, rowH };
      });

      const trialsSectionH =
        trialLayouts.length > 0
          ? 52 + trialLayouts.reduce((s, row) => s + row.rowH + 10, 0) + 10
          : 0;
      const cardH = 264 + trialsSectionH;

      if (draw) {
        fillRoundRect(ctx, OUTER_PAD, y, CONTENT_W, cardH, 28, '#FFFFFF', '#E2E8F0', 1.5);
        ctx.font = secFont;
        ctx.fillStyle = '#0F172A';
        ctx.textBaseline = 'top';
        ctx.fillText(titleText, OUTER_PAD + cardPad, y + 30);

        // 堆叠进度条
        const barY = y + 78;
        const barH = 26;
        fillRoundRect(ctx, barX, barY, barW, barH, 13, '#F1F5F9');

        const segments = [
          { count: v.independent, color: '#10B981' },
          { count: v.verbal, color: '#F59E0B' },
          { count: v.model, color: '#FB923C' },
          { count: v.physical, color: '#EA580C' },
          { count: v.failed, color: '#F43F5E' },
        ];
        if (v.total > 0) {
          ctx.save();
          roundRectPath(ctx, barX, barY, barW, barH, 13);
          ctx.clip();
          let sx = barX;
          for (const seg of segments) {
            if (seg.count <= 0) continue;
            const sw = (seg.count / v.total) * barW;
            ctx.fillStyle = seg.color;
            ctx.fillRect(sx, barY, Math.ceil(sw) + 1, barH);
            sx += sw;
          }
          ctx.restore();
        }

        // 5 格指标卡
        const metrics = [
          { label: '独立完成', val: `${v.independent} 次`, bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' },
          { label: '口头提示', val: `${v.verbal} 次`, bg: '#FFFBEB', color: '#B45309', border: '#FDE68A' },
          { label: '示范后做', val: `${v.model} 次`, bg: '#FFF7ED', color: '#C2410C', border: '#FED7AA' },
          { label: '手把手', val: `${v.physical} 次`, bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA' },
          { label: '错/未答', val: `${v.failed} 次`, bg: '#F1F5F9', color: '#475569', border: '#CBD5E1' },
        ];
        const gap = 14;
        const mw = (innerW - gap * 4) / 5;
        metrics.forEach((m, idx) => {
          const mx = barX + idx * (mw + gap);
          const my = y + 124;
          fillRoundRect(ctx, mx, my, mw, 84, 16, m.bg, m.border, 1.2);
          ctx.font = `700 18px ${FONT_SANS}`;
          ctx.fillStyle = m.color;
          ctx.textBaseline = 'top';
          ctx.fillText(m.label, mx + 14, my + 14);
          ctx.font = `800 28px ${FONT_SANS}`;
          ctx.fillText(m.val, mx + 14, my + 42);
        });

        ctx.font = subFont;
        ctx.fillStyle = '#64748B';
        ctx.fillText(
          `最长连续独立：${v.maxStreak} 次${v.maxStreak >= 3 ? '（已达到退辅助参考线）' : ''}`,
          barX,
          y + 224,
        );

        if (trialLayouts.length > 0) {
          ctx.strokeStyle = '#E2E8F0';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(barX, y + 262);
          ctx.lineTo(barX + innerW, y + 262);
          ctx.stroke();

          ctx.font = `800 21px ${FONT_SANS}`;
          ctx.fillStyle = '#334155';
          ctx.textBaseline = 'top';
          ctx.fillText(`📝 本次练习题目（共 ${trialLayouts.length} 题）`, barX, y + 278);

          let ty = y + 316;
          for (const row of trialLayouts) {
            fillRoundRect(ctx, barX, ty, innerW, row.rowH, 14, '#F8FAFC', '#E2E8F0', 1);
            drawWrappedText(ctx, row.askLines, barX + 16, ty + 11, 29, trialAskFont, '#1E293B', true);
            let px = barX + innerW - 14 - row.pillsW;
            row.trial.results.forEach((res, rIdx) => {
              const st = trialPalette[res.status] ?? trialPalette.pending;
              measureAndDrawPill(ctx, px, ty + 9, res.label, {
                font: trialPillFont,
                bg: st.bg,
                color: st.text,
                border: st.border,
                padX: 12,
                height: 30,
                draw: true,
              });
              px += row.pillWidths[rIdx] + 6;
            });
            ty += row.rowH + 10;
          }
        }
      }
      y += cardH + 24;
    } else {
      const v = data.visual;
      const cols = 2;
      const gap = 14;
      const boxW = (innerW - gap) / cols;
      const boxH = 74;
      const rows = Math.max(1, Math.ceil(v.steps.length / cols));
      const frontierLines = wrapTextLines(
        ctx,
        v.frontierOrder !== null && v.frontierName
          ? `▲ 能力前沿：第 ${v.frontierOrder} 步「${v.frontierName}」（从这里开始需要帮助，下次优先从此处巩固退辅助）`
          : '✓ 本条行为链末遍已全程独立完成，无卡点步骤',
        innerW - 36,
        smallFont,
      );
      const frontierH = 24 + frontierLines.length * 30;
      const cardH = 30 + 50 + rows * (boxH + gap) + 12 + frontierH + 28;

      if (draw) {
        fillRoundRect(ctx, OUTER_PAD, y, CONTENT_W, cardH, 28, '#FFFFFF', '#E2E8F0', 1.5);
        ctx.font = secFont;
        ctx.fillStyle = '#0F172A';
        ctx.textBaseline = 'top';
        ctx.fillText(
          `行为链步骤表现 · ${v.modeLabel}（共 ${v.runCount} 遍 · 末遍独立 ${v.independentSteps}/${v.totalSteps} 步）`,
          OUTER_PAD + cardPad,
          y + 30,
        );

        const stepPalette: Record<string, { bg: string; border: string; text: string; dashed?: boolean }> = {
          help: { bg: '#F8FAFC', border: '#CBD5E1', text: '#64748B' },
          independent: { bg: '#ECFDF5', border: '#A7F3D0', text: '#047857' },
          prompted: { bg: '#FFFBEB', border: '#FCD34D', text: '#B45309' },
          failed: { bg: '#FFF1F2', border: '#FDA4AF', text: '#BE123C' },
          skipped: { bg: '#F8FAFC', border: '#94A3B8', text: '#64748B', dashed: true },
        };

        v.steps.forEach((st, idx) => {
          const r = Math.floor(idx / cols);
          const c = idx % cols;
          const sx = OUTER_PAD + cardPad + c * (boxW + gap);
          const sy = y + 80 + r * (boxH + gap);
          const sp = stepPalette[st.status] ?? stepPalette.help;
          const isFrontier = v.frontierOrder === st.order;
          fillRoundRect(
            ctx,
            sx,
            sy,
            boxW,
            boxH,
            16,
            sp.bg,
            isFrontier ? '#F59E0B' : sp.border,
            isFrontier ? 3 : 1.4,
            Boolean(sp.dashed),
          );
          ctx.font = `700 22px ${FONT_SANS}`;
          ctx.fillStyle = '#0F172A';
          ctx.textBaseline = 'middle';
          ctx.fillText(`${st.order}. ${st.name}`, sx + 18, sy + boxH / 2 + 1);

          const tagW = measureAndDrawPill(ctx, 0, 0, st.promptShort, {
            font: `800 18px ${FONT_SANS}`,
            bg: '#FFFFFF',
            color: sp.text,
            border: sp.border,
            padX: 14,
            height: 34,
            draw: false,
          });
          measureAndDrawPill(ctx, sx + boxW - tagW - 14, sy + (boxH - 34) / 2, st.promptShort, {
            font: `800 18px ${FONT_SANS}`,
            bg: '#FFFFFF',
            color: sp.text,
            border: sp.border,
            padX: 14,
            height: 34,
            draw: true,
          });
        });

        const fy = y + 80 + rows * (boxH + gap) + 10;
        const fStyle =
          v.frontierOrder !== null
            ? { bg: '#FFFBEB', border: '#FDE68A', text: '#B45309' }
            : { bg: '#ECFDF5', border: '#A7F3D0', text: '#047857' };
        fillRoundRect(ctx, OUTER_PAD + cardPad, fy, innerW, frontierH, 16, fStyle.bg, fStyle.border, 1.5);
        drawWrappedText(ctx, frontierLines, OUTER_PAD + cardPad + 18, fy + 14, 30, smallFont, fStyle.text, true);
      }

      y += cardH + 24;
    }
  }

  // -------------------------------------------------------------------------
  // 4. 三行记录 + 原话样本
  // -------------------------------------------------------------------------
  {
    const secFont = `800 26px ${FONT_SANS}`;
    const labelFont = `800 21px ${FONT_SANS}`;
    const bodyFont = `500 22px ${FONT_SANS}`;

    const rows = [
      { label: '做了什么', text: data.threeLines.did, bar: pal.accent },
      { label: '做到了什么', text: data.threeLines.achieved, bar: '#10B981' },
      { label: '卡在哪', text: data.threeLines.stuck, bar: '#F59E0B' },
    ].map((r) => ({ ...r, lines: wrapTextLines(ctx, r.text, innerW - 34, bodyFont) }));

    const quoteLines = data.quotes.flatMap((q) => wrapTextLines(ctx, `「${q}」`, innerW - 44, bodyFont));
    const quoteBoxH = data.quotes.length > 0 ? 52 + quoteLines.length * 32 + 16 : 0;

    let bodyH = 0;
    for (const r of rows) {
      bodyH += 34 + r.lines.length * 32 + 18;
    }
    const cardH = 32 + 46 + bodyH + (quoteBoxH > 0 ? 6 + quoteBoxH : 0) + 22;

    if (draw) {
      fillRoundRect(ctx, OUTER_PAD, y, CONTENT_W, cardH, 28, '#FFFFFF', '#E2E8F0', 1.5);
      ctx.font = secFont;
      ctx.fillStyle = '#0F172A';
      ctx.textBaseline = 'top';
      ctx.fillText('结构化三行记录', OUTER_PAD + cardPad, y + 30);
    }

    let cy = y + 78;
    for (const r of rows) {
      const blockH = 30 + r.lines.length * 32;
      if (draw) {
        fillRoundRect(ctx, OUTER_PAD + cardPad, cy + 2, 7, blockH - 4, 4, r.bar);
        ctx.font = labelFont;
        ctx.fillStyle = '#334155';
        ctx.textBaseline = 'top';
        ctx.fillText(r.label, OUTER_PAD + cardPad + 22, cy);
      }
      drawWrappedText(ctx, r.lines, OUTER_PAD + cardPad + 22, cy + 32, 32, bodyFont, '#0F172A', draw);
      cy += blockH + 18;
    }

    if (data.quotes.length > 0) {
      cy += 4;
      if (draw) {
        fillRoundRect(ctx, OUTER_PAD + cardPad, cy, innerW, quoteBoxH, 18, '#F8FAFC', '#E2E8F0', 1);
        ctx.font = labelFont;
        ctx.fillStyle = '#475569';
        ctx.textBaseline = 'top';
        ctx.fillText('💬 学生原话照录', OUTER_PAD + cardPad + 20, cy + 16);
      }
      drawWrappedText(ctx, quoteLines, OUTER_PAD + cardPad + 20, cy + 50, 32, bodyFont, '#1E293B', draw);
    }

    y += cardH + 24;
  }

  // -------------------------------------------------------------------------
  // 5. 「今晚回家只练这 1 步」家庭配合卡
  // -------------------------------------------------------------------------
  {
    const secFont = `800 28px ${FONT_SANS}`;
    const bodyFont = `600 22px ${FONT_SANS}`;
    const subFont = `500 21px ${FONT_SANS}`;

    const hiLines = data.homeAction.highlight
      ? wrapTextLines(ctx, `✨ 闪光原话：「${data.homeAction.highlight}」`, innerW - 36, bodyFont)
      : [];
    const hiH = hiLines.length > 0 ? 24 + hiLines.length * 32 : 0;

    const tipLines = wrapTextLines(ctx, `👉 怎么练：${data.homeAction.stepTip}`, innerW, bodyFont);
    const avoidLines = wrapTextLines(ctx, `⚠️ 别做这些：${data.homeAction.avoidTip}`, innerW, subFont);

    const cardH =
      32 +
      46 +
      (hiH > 0 ? hiH + 16 : 0) +
      tipLines.length * 33 +
      16 +
      avoidLines.length * 31 +
      32;

    if (draw) {
      fillRoundRect(ctx, OUTER_PAD, y, CONTENT_W, cardH, 28, '#FFFBEB', '#FCD34D', 2);
      ctx.font = secFont;
      ctx.fillStyle = '#92400E';
      ctx.textBaseline = 'top';
      ctx.fillText(`🏡 ${data.homeAction.title}`, OUTER_PAD + cardPad, y + 30);
    }

    let cy = y + 78;
    if (hiLines.length > 0) {
      if (draw) {
        fillRoundRect(ctx, OUTER_PAD + cardPad, cy, innerW, hiH, 16, '#ECFDF5', '#A7F3D0', 1.2);
      }
      drawWrappedText(ctx, hiLines, OUTER_PAD + cardPad + 18, cy + 12, 32, bodyFont, '#065F46', draw);
      cy += hiH + 16;
    }

    cy += drawWrappedText(ctx, tipLines, OUTER_PAD + cardPad, cy, 33, bodyFont, '#78350F', draw);
    cy += 16;
    drawWrappedText(ctx, avoidLines, OUTER_PAD + cardPad, cy, 31, subFont, '#92400E', draw);

    y += cardH + 26;
  }

  // -------------------------------------------------------------------------
  // 6. 底部品牌与免责声明
  // -------------------------------------------------------------------------
  {
    const brandFont = `800 20px ${FONT_SANS}`;
    const discFont = `500 18px ${FONT_SANS}`;
    if (draw) {
      ctx.font = brandFont;
      ctx.fillStyle = '#475569';
      ctx.textBaseline = 'top';
      ctx.fillText(data.footer.brand, OUTER_PAD + 8, y);

      ctx.font = discFont;
      ctx.fillStyle = '#94A3B8';
      ctx.fillText(data.footer.disclaimer, OUTER_PAD + 8, y + 30);
    }
    y += 72;
  }

  return y + OUTER_PAD - 16;
}

export function renderDeliveryCardCanvas(data: DeliveryCardData): HTMLCanvasElement {
  return renderMeasuredCanvas((ctx, draw) => layoutAndDraw(ctx, data, draw));
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 导出失败'));
    }, 'image/png');
  });
}

interface KidBuddyAndroidBridge {
  sharePng?: (base64Png: string, fileName: string, title: string) => boolean;
  savePngToGallery?: (base64Png: string, fileName: string) => boolean;
}

function androidBridge(): KidBuddyAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { KidBuddyAndroid?: KidBuddyAndroidBridge }).KidBuddyAndroid ?? null;
}

function canvasToPngBase64(canvas: HTMLCanvasElement): string {
  const dataUrl = canvas.toDataURL('image/png');
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

export function hasAndroidNativeImageBridge(): boolean {
  const bridge = androidBridge();
  return Boolean(bridge && (typeof bridge.sharePng === 'function' || typeof bridge.savePngToGallery === 'function'));
}

export function isMobileOrTablet(): boolean {
  if (hasAndroidNativeImageBridge()) return true;
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|HarmonyOS|OpenHarmony|iPhone|iPad|iPod|Mobile|Tablet/i.test(ua)) return true;
  return navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua);
}

export function canSharePngFile(): boolean {
  if (typeof androidBridge()?.sharePng === 'function') return true;
  try {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof File === 'undefined') {
      return false;
    }
    if (typeof navigator.canShare !== 'function') return false;
    const probe = new File([new Uint8Array(1)], 'card.png', { type: 'image/png' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export async function shareCanvasPng(
  canvas: HTMLCanvasElement,
  fileName: string,
  title: string,
): Promise<'shared' | 'cancelled' | 'unsupported'> {
  const bridge = androidBridge();
  if (typeof bridge?.sharePng === 'function') {
    try {
      return bridge.sharePng(canvasToPngBase64(canvas), fileName, title) ? 'shared' : 'unsupported';
    } catch {
      return 'unsupported';
    }
  }
  try {
    if (!canSharePngFile()) return 'unsupported';
    const blob = await canvasToPngBlob(canvas);
    const file = new File([blob], fileName, { type: 'image/png' });
    await navigator.share({ files: [file], title });
    return 'shared';
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
    return 'unsupported';
  }
}

export async function copyCanvasImageToClipboard(canvas: HTMLCanvasElement): Promise<boolean> {
  try {
    // 移动端/平板端（安卓/鸿蒙/iOS）的微信输入框不支持粘贴剪贴板 PNG，且浏览器常静默 resolve 误报成功
    if (isMobileOrTablet()) return false;
    if (typeof ClipboardItem === 'undefined' || !navigator?.clipboard?.write) {
      return false;
    }
    const blob = await canvasToPngBlob(canvas);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}

export async function downloadCanvasPng(canvas: HTMLCanvasElement, fileName: string): Promise<void> {
  const bridge = androidBridge();
  if (typeof bridge?.savePngToGallery === 'function') {
    const ok = bridge.savePngToGallery(canvasToPngBase64(canvas), fileName);
    if (!ok) throw new Error('保存到系统相册失败');
    return;
  }
  const blob = await canvasToPngBlob(canvas);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // 延迟释放 ObjectURL：移动端/Safari 同步 revoke 会中断尚未开始的下载
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
