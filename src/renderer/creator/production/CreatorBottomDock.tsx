import { CreatorComposer } from './AiComposer';
import type { CreatorComposerProps } from './types';
import './production.css';

export interface CreatorBottomDockProps extends CreatorComposerProps {
  /** 宿主用于追加容器类名，例如给独立窗口加安全区。 */
  className?: string;
}

/**
 * 独立底部视图：单独挂载底部受控输入器，不依赖窄左栏或工作台外壳。
 * 宿主可以把它放进主窗口底部，或放进单独的底部窗口；组件自身只发回调。
 */
export const CreatorBottomDock = ({ className = '', ...composer }: CreatorBottomDockProps) => (
  <div
    className={`ct-bottom-view ${composer.open ? 'is-open' : 'is-collapsed'} ${className}`.trim()}
    data-composer-open={composer.open ? 'true' : 'false'}
  >
    <CreatorComposer {...composer} />
  </div>
);
