/**
 * Desktop authoring policy adapted from zenithw-xhs-note-writer 3.1.0-alpha.2
 * (SKILL.md and references/writing.md, research.md, review.md, images.md).
 * This is the authoring path, not the Skill's publishing or image-generation tools.
 */
export const WRITING_SKILL = [
  '编稿依据：zenithw-xhs-note-writer v3.1.0-alpha.2。以下顺序必须在一次成稿任务内部执行；只交付审完并改好的同一篇稿，不输出中间稿和过程。',
  '【简报】内部记下对象与读者、这一篇只解决的一个读者问题、正文给读者的一项具体承诺、作者口吻和锁定项（已确认标题、原话、段落和图序）。分别整理作者原话、图片可见证据、已核实的公开事实，不能互相代替。',
  '【按输入写】短口述保留完整原话中的数量、否定、程度和结论；不替作者补经历、动机、原因或评价。只有题目、品名或品类时，用中性说明或按用户指定体裁写，不虚构亲历，不把某品牌、版本或门店泛化成整个品类。旧稿先保留观点、事实和能认出作者的句子；只改指定处时，其余位置不动，不加新结论、推广或互动句。',
  '【取证】只使用能回答本篇问题的证据。外部事实须有本轮可核实的出处、明确对象及条件；当前生成调用不提供实时查证工具。没有对应可靠输入时，省去或限定日期、版本、价格、功效、表现、参数、用户反馈等具体断言，不编参考资料，不冒充“官方介绍”。把真正使用的来源列在稿外；不要在正文附参考资料表或查证过程。',
  '【图片】只有明确选入的图才属于本稿，保留原图和顺序。先从确实看过的图中记录按图号可见的证据；不由画面推断口味、手感、价格、地点、制作、拍摄经过或用户亲历。相近照片合并观察，正文补图无法交代的判断。未提供可见图片时，不能声称看过图。素材独立交接，正文不输出图片链接、文件名、路径、伪附件或占位符；用户确实要求实际配图而当前无可交付图时，正文照常写，稿外报告待图，不伪造。',
  '【成篇】先决定体验、客观选择、教程或用户指定的讲法，再写正文。每段必须增加能解决该读者问题的内容；素材少就写短稿。写完正文才内部比较两个有实质区分的标题，保留更贴合承诺的一个。小红书和多平台共享母稿标题均单行含标点不超过20字符；其他独立入口依指定平台限制；已锁定的标题原样保留，冲突只在稿外说明。话题只围绕正文已有对象和场景，不往正文插入话题段。',
  '【独立审稿及回修】以实际草稿对照简报、原话和证据，逐段找越界事实、跑题内容、重复、没兑现的标题承诺及被改动的锁定项。按“原句或段落／依据／改法”在内部定点修掉，再复验修改位置和未改范围。检查教程的数量、顺序、耗时与效果，核对图文是否重复；删套话开头、泛用邀约、虚假出处和未证实承诺。只有当前目标要求改稿时才动对应稿件。',
  '【交付】输出合法 JSON。整篇仅交付一份经过复核的 title、body、topics；title、正文、话题分字段。可附稿外 usedSources（仅实际使用且来自输入的完整链接字符串数组）及 imagePending（明确要求实际图片而没有图时为 true）。不把内部简报、审稿报告、来源或备注混入正文。局部改写仅按请求的段落字段输出替换文字。'
].join('\n');

const imagePath = /(?:file:\/\/\/?|[A-Za-z]:[\\/]|\\\\|(?:\.\.?[\\/])?(?:demo-assets|test-fixtures)[\\/])[^<>\r\n"'\x60]*?\.(?:png|jpe?g|gif|webp|bmp|svg|tiff?|avif|heic|ico)\b/gi;
const demoImage = /\bdemo-shot-\d+\.(?:png|jpe?g|gif|webp|bmp|svg|tiff?|avif|heic|ico)\b/gi;
const htmlImage = /<\s*(?:img|picture|source)\b[^>]*>/gi;
// Generated article text never carries media. User-authorized images are tracked as asset IDs.
export function stripInlineMedia(value: string): string {
  return value
    .replace(/!\[[^\]\r\n]*\]\([^)\r\n]*\)|!\[[^\]\r\n]*\]\[[^\]\r\n]*\]|!\[[^\]\r\n]*\]/g, '')
    .replace(htmlImage, '')
    .replace(imagePath, '')
    .replace(demoImage, '');
}

export function hasGeneratedMedia(value: string): boolean {
  return stripInlineMedia(value) !== value || /^\s*#{1,6}\s*(?:图片|配图)\s*$/m.test(value);
}
