import { describe, expect, it } from 'vitest';
import {
  createInitialComposerPresentation,
  deriveComposerDraftSummary,
  reduceComposerPresentation,
  type ComposerInteractionLocks,
  type ComposerPresentationEvent,
  type ComposerPresentationInput,
} from '../composer-presentation';

const baseLocks: ComposerInteractionLocks = {
  focusWithinComposer: true,
  registeredOverlayOpenCount: 0,
  nativePickerActive: false,
  dictationActive: false,
  isComposing: false,
  pointerInsideComposer: false,
};

function makeInput(overrides: Partial<ComposerPresentationInput> = {}): ComposerPresentationInput {
  const draftSummary = deriveComposerDraftSummary(overrides.hasDraft ? '草稿' : '', []);
  return {
    disabled: false,
    hasDraft: false,
    draftSummary,
    locks: baseLocks,
    ...overrides,
  };
}

function run(
  mode: 'collapsed' | 'expanded',
  input: ComposerPresentationInput,
  event: ComposerPresentationEvent,
) {
  return reduceComposerPresentation({ mode }, input, event);
}

describe('composer-presentation 状态机不变量', () => {
  it('T-CSC-PSM1 MOUNT/SESSION_CHANGED 初始折叠，恢复草稿仅展示摘要不自动展开', () => {
    const input = makeInput({
      hasDraft: true,
      draftSummary: deriveComposerDraftSummary('恢复的草稿\n第二行', [{ id: 'p1' }]),
    });
    expect(createInitialComposerPresentation(input)).toEqual({ mode: 'collapsed', effect: 'noop' });
    expect(run('expanded', input, { type: 'MOUNT' })).toEqual({ mode: 'collapsed', effect: 'noop' });
    expect(run('expanded', input, { type: 'SESSION_CHANGED' })).toEqual({ mode: 'collapsed', effect: 'noop' });
  });

  it('T-CSC-PSM2 聚焦/回填展开；disabled 固定折叠且拒绝展开', () => {
    expect(run('collapsed', makeInput(), { type: 'INPUT_FOCUS_OR_TAP' })).toEqual({
      mode: 'expanded',
      effect: 'noop',
    });
    expect(run('collapsed', makeInput(), { type: 'REFILL_OR_PART_INJECTED' })).toEqual({
      mode: 'expanded',
      effect: 'noop',
    });
    const disabledInput = makeInput({ disabled: true });
    expect(run('collapsed', disabledInput, { type: 'INPUT_FOCUS_OR_TAP' })).toEqual({
      mode: 'collapsed',
      effect: 'noop',
    });
    expect(run('collapsed', disabledInput, { type: 'REFILL_OR_PART_INJECTED' })).toEqual({
      mode: 'collapsed',
      effect: 'noop',
    });
  });

  it('T-CSC-PSM3 DISABLED_CHANGED(true) 从 expanded 收敛并释放焦点，disabled=false 不自动展开', () => {
    const input = makeInput({ hasDraft: true });
    expect(run('expanded', input, { type: 'DISABLED_CHANGED', disabled: true })).toEqual({
      mode: 'collapsed',
      effect: 'releaseFocus',
    });
    expect(run('collapsed', makeInput(), { type: 'DISABLED_CHANGED', disabled: false })).toEqual({
      mode: 'collapsed',
      effect: 'noop',
    });
  });

  it('T-CSC-PSM4 外部 pointerdown：浮层优先消费手势不连带收起；真正外部无草稿收起并释放焦点（不依赖 focusWithin）', () => {
    const overlayInput = makeInput({
      hasDraft: false,
      locks: { ...baseLocks, registeredOverlayOpenCount: 1 },
    });
    expect(run('expanded', overlayInput, { type: 'OUTSIDE_POINTER_DOWN' })).toEqual({
      mode: 'expanded',
      effect: 'dismissOverlay',
    });
    expect(run('expanded', makeInput(), { type: 'OUTSIDE_POINTER_DOWN', insideComposer: true })).toEqual({
      mode: 'expanded',
      effect: 'noop',
    });
    expect(run('expanded', makeInput(), { type: 'OUTSIDE_POINTER_DOWN' })).toEqual({
      mode: 'collapsed',
      effect: 'releaseFocus',
    });
  });

  it('T-CSC-PSM5 外部 pointerdown 遇草稿/语音/IME/原生选择器/指针在编辑器内任一锁保持展开', () => {
    const cases: Array<Partial<ComposerPresentationInput>> = [
      { hasDraft: true },
      { locks: { ...baseLocks, dictationActive: true } },
      { locks: { ...baseLocks, isComposing: true } },
      { locks: { ...baseLocks, nativePickerActive: true } },
      { locks: { ...baseLocks, pointerInsideComposer: true } },
    ];
    for (const overrides of cases) {
      const input = makeInput({ hasDraft: false, ...overrides });
      expect(run('expanded', input, { type: 'OUTSIDE_POINTER_DOWN' })).toEqual({
        mode: 'expanded',
        effect: 'noop',
      });
    }
  });

  it('T-CSC-PSM6 FOCUS_LEFT_COMPOSER / SOFT_KEYBOARD_DISMISSED 仅无草稿无活动锁才收起', () => {
    for (const event of [
      { type: 'FOCUS_LEFT_COMPOSER' as const },
      { type: 'SOFT_KEYBOARD_DISMISSED' as const },
    ]) {
      expect(run('expanded', makeInput(), event)).toEqual({ mode: 'collapsed', effect: 'noop' });
      expect(run('expanded', makeInput({ hasDraft: true }), event)).toEqual({
        mode: 'expanded',
        effect: 'noop',
      });
      expect(
        run(
          'expanded',
          makeInput({ locks: { ...baseLocks, dictationActive: true } }),
          event,
        ),
      ).toEqual({ mode: 'expanded', effect: 'noop' });
      expect(
        run(
          'expanded',
          makeInput({ locks: { ...baseLocks, registeredOverlayOpenCount: 1 } }),
          event,
        ),
      ).toEqual({ mode: 'expanded', effect: 'noop' });
    }
  });

  it('T-CSC-PSM7 EXPLICIT_COLLAPSE 允许带草稿收起，锁存续期间拒绝', () => {
    expect(run('expanded', makeInput({ hasDraft: true }), { type: 'EXPLICIT_COLLAPSE' })).toEqual({
      mode: 'collapsed',
      effect: 'releaseFocus',
    });
    const deniedLocks: Array<Partial<ComposerInteractionLocks>> = [
      { dictationActive: true },
      { isComposing: true },
      { nativePickerActive: true },
      { registeredOverlayOpenCount: 1 },
    ];
    for (const lock of deniedLocks) {
      expect(
        run('expanded', makeInput({ locks: { ...baseLocks, ...lock } }), { type: 'EXPLICIT_COLLAPSE' }),
      ).toEqual({ mode: 'expanded', effect: 'noop' });
    }
  });

  it('T-CSC-PSM8 SUBMIT_SETTLED 仅清空且无新草稿/锁时收起，否则保持展开', () => {
    expect(
      run('expanded', makeInput(), {
        type: 'SUBMIT_SETTLED',
        clearedSubmittedContent: true,
        hasNewDraft: false,
      }),
    ).toEqual({ mode: 'collapsed', effect: 'releaseFocus' });

    expect(
      run('expanded', makeInput(), {
        type: 'SUBMIT_SETTLED',
        clearedSubmittedContent: true,
        hasNewDraft: true,
      }),
    ).toEqual({ mode: 'expanded', effect: 'noop' });

    expect(
      run('expanded', makeInput(), {
        type: 'SUBMIT_SETTLED',
        clearedSubmittedContent: false,
        hasNewDraft: false,
      }),
    ).toEqual({ mode: 'expanded', effect: 'noop' });

    expect(
      run(
        'expanded',
        makeInput({ locks: { ...baseLocks, dictationActive: true } }),
        { type: 'SUBMIT_SETTLED', clearedSubmittedContent: true, hasNewDraft: false },
      ),
    ).toEqual({ mode: 'expanded', effect: 'noop' });

    expect(
      run(
        'expanded',
        makeInput({ disabled: true }),
        { type: 'SUBMIT_SETTLED', clearedSubmittedContent: true, hasNewDraft: false },
      ),
    ).toEqual({ mode: 'collapsed', effect: 'releaseFocus' });
  });

  it('T-CSC-PSM9 KEY_ESCAPE 先关闭内部浮层，否则无草稿/锁收起，有草稿保持展开', () => {
    expect(
      run(
        'expanded',
        makeInput({ locks: { ...baseLocks, registeredOverlayOpenCount: 1 } }),
        { type: 'KEY_ESCAPE' },
      ),
    ).toEqual({ mode: 'expanded', effect: 'dismissOverlay' });
    expect(run('expanded', makeInput(), { type: 'KEY_ESCAPE' })).toEqual({
      mode: 'collapsed',
      effect: 'releaseFocus',
    });
    expect(run('expanded', makeInput({ hasDraft: true }), { type: 'KEY_ESCAPE' })).toEqual({
      mode: 'expanded',
      effect: 'noop',
    });
    expect(
      run(
        'expanded',
        makeInput({ locks: { ...baseLocks, isComposing: true } }),
        { type: 'KEY_ESCAPE' },
      ),
    ).toEqual({ mode: 'expanded', effect: 'noop' });
  });
});

describe('deriveComposerDraftSummary', () => {
  it('T-CSC-PSM10 仅首行截断、保留长度/片段计数，不复制片段正文', () => {
    const longLine = '超长首行'.repeat(30);
    const summary = deriveComposerDraftSummary(`${longLine}\n第二行`, [
      { id: 'p1', type: 'text', text: '片段正文不应出现在摘要' },
      { id: 'p2', type: 'image' },
    ]);
    expect(summary.hasText).toBe(true);
    expect(summary.textPreview.startsWith('超长首行')).toBe(true);
    expect(summary.textPreview.length).toBeLessThanOrEqual(81);
    expect(summary.textPreview.endsWith('…')).toBe(true);
    expect(summary.textPreview).not.toContain('第二行');
    expect(summary.textLength).toBe(`${longLine}\n第二行`.length);
    expect(summary.partCount).toBe(2);
    expect(summary.hasAttachments).toBe(true);
    expect(JSON.stringify(summary)).not.toContain('片段正文不应出现在摘要');
  });

  it('空/纯空白文本与无片段摘要', () => {
    const empty = deriveComposerDraftSummary('   \n', []);
    expect(empty.hasText).toBe(false);
    expect(empty.textPreview).toBe('');
    expect(empty.partCount).toBe(0);
    expect(empty.hasAttachments).toBe(false);
  });
});
