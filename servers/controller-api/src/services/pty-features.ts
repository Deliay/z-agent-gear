export interface ControllerPtyFeaturesView {
  tuiAttach: boolean;
  ptyCliHook: boolean;
}

/** 不可信 register 载荷白名单归一：仅严格 === true 且 ptyAvailable === true 才为 true。 */
export function normalizePtyFeatures(raw: unknown, ptyAvailable: unknown): ControllerPtyFeaturesView {
  if (ptyAvailable !== true) return { tuiAttach: false, ptyCliHook: false };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { tuiAttach: false, ptyCliHook: false };
  }
  const record = raw as Record<string, unknown>;
  return {
    tuiAttach: record.tuiAttach === true,
    ptyCliHook: record.ptyCliHook === true,
  };
}
