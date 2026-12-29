/** IM 绑定状态变化事件（OAuth 回调成功后通知成员视图刷新 imUserBindings）。 */
export const IM_BINDING_REFRESH_EVENT = 'zag:im-binding-refresh';

export function notifyImBindingRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(IM_BINDING_REFRESH_EVENT));
}
