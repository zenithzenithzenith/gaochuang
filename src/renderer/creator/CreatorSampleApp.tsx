import { CreatorWorkbenchDemo } from './demo/CreatorWorkbenchDemo';

/**
 * 独立样板壳。第二批把正式受控组件挂到演示数据上，
 * 第一批工作区样板以「调试工作区」入口保留在左侧导航底部。
 * 正式应用应直接挂载 `production/CreatorWorkbench` 并传入真实 props。
 */
export const CreatorSampleApp = () => <CreatorWorkbenchDemo />;
