import type { PlatformId } from '../../shared/types';
import xhs from '../assets/platforms/xhs.png?url';
import csdn from '../assets/platforms/csdn.jpg?url';
import douyin from '../assets/platforms/douyin.jpg?url';
import youtube from '../assets/platforms/youtube.jpg?url';
import kuaishou from '../assets/platforms/kuaishou.jpg?url';
import bilibili from '../assets/platforms/bilibili.jpg?url';
import wechatMp from '../assets/platforms/wechat-mp.png?url';
import wechatChannels from '../assets/platforms/wechat-channels.png?url';
import devto from '../assets/platforms/devto.png?url';
import juejin from '../assets/platforms/juejin.png?url';
import zhihu from '../assets/platforms/zhihu.png?url';
import tiktok from '../assets/platforms/tiktok.png?url';

// One offline registry for the canvas and editor. Provenance is recorded in assets/platforms/SOURCES.tsv.
const platformIcons: Record<PlatformId, string> = {
  xhs, csdn, douyin, youtube, kuaishou, bilibili, 'wechat-mp': wechatMp,
  'wechat-channels': wechatChannels, devto, juejin, zhihu, tiktok
};

export const PlatformBrandIcon = ({ platform }: { platform: PlatformId }) => (
  <img className="platform-brand-icon" src={platformIcons[platform]} alt="" draggable={false} aria-hidden="true" />
);
