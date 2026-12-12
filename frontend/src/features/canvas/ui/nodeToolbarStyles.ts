// SPDX-License-Identifier: Elastic-2.0
export const TOOLBAR_BUTTON_RADIUS_CLASS = "rounded-[var(--ui-radius-lg)]";
export const NODE_FLOATING_TOOLBAR_SURFACE_CLASS =
  "rounded-[var(--ui-radius-xl)] border !border-[var(--ui-border-strong)] !bg-[var(--ui-surface-modal)] !shadow-none";
// 扁平菜单项：去掉独立边框与胶囊背景，融入工具栏整条；仅靠 hover 高亮区分。
export const TOOLBAR_NEUTRAL_BUTTON_CLASS =
  "!border-transparent !bg-transparent text-text-dark hover:!bg-text-dark/[0.07] focus-visible:!ring-2 focus-visible:!ring-[rgb(var(--accent-rgb))] data-[state=open]:!bg-text-dark/[0.07] data-[state=open]:!shadow-none";
export const TOOLBAR_TEXT_BUTTON_CLASS = `h-9 ${TOOLBAR_BUTTON_RADIUS_CLASS} px-3 text-sm ${TOOLBAR_NEUTRAL_BUTTON_CLASS}`;
export const TOOLBAR_MENU_CONTENT_CLASS =
  "z-[120] rounded-[var(--ui-radius-xl)] border-[var(--ui-border-strong)] bg-[var(--ui-surface-modal)] text-text-dark shadow-[var(--ui-shadow-panel)]";
export const TOOLBAR_MENU_ITEM_CLASS =
  "gap-2 rounded-[var(--ui-radius-lg)] text-text-dark focus:bg-text-dark/[0.07] focus:text-text-dark";
