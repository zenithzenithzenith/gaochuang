import type { WorkspacePlatformCard } from './creator-contract';

export type DeliveryStep = 'local' | 'fill' | 'save' | 'verify' | 'open' | 'upload-check';
export interface EditorDeliveryFeedback {
  step: DeliveryStep;
  tone: 'pending' | 'success' | 'warning';
  message: string;
  manualSteps?: string[];
}

export const DELIVERY_STEP_LABEL: Record<DeliveryStep, string> = {
  local: '本地版本', fill: '填入编辑页', save: '网页草稿', verify: '重开核对', open: '工作卡', 'upload-check': '视频上传核对'
};

export function getWebDraftNextAction(input: {
  cardOpen: boolean;
  collapsed: boolean;
  pageState: WorkspacePlatformCard['pageState'];
  busy: boolean;
  title: string;
  body: string;
  titleOverLimit: boolean;
  requireTextFields?: boolean;
  validationError?: string;
}): { action: 'fill' | 'open-card' | 'open-editor' | 'wait' | 'blocked'; hint: string } {
  if (input.busy) return { action: 'wait', hint: '正在处理，请等当前操作完成。' };
  if (!input.cardOpen) return { action: 'open-card', hint: '工作卡还没打开，本地草稿仍保留。' };
  if (input.collapsed) return { action: 'blocked', hint: '双击画布上的平台图标展开工作卡，再填入。' };
  if (input.pageState === 'login_required') return { action: 'blocked', hint: '请先在右侧工作卡登录。' };
  if (input.pageState === 'loading') return { action: 'wait', hint: '右侧编辑页正在加载。' };
  if (input.pageState !== 'editor_ready') return { action: 'open-editor', hint: '右侧还没到编辑页。' };
  if (input.titleOverLimit) return { action: 'blocked', hint: '标题超过平台上限，请先缩短。' };
  if (input.validationError) return { action: 'blocked', hint: input.validationError };
  if (input.requireTextFields !== false) {
    if (!input.body.trim()) return { action: 'blocked', hint: '请先填写正文。' };
    if (!input.title.trim()) return { action: 'blocked', hint: '请先填写标题。' };
  }
  return { action: 'fill', hint: '只填入右侧编辑页，不会自动保存或发布。' };
}
