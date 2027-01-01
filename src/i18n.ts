import { getLanguage } from "obsidian";

const en = {
  // Canvas & toolbar chrome
  newCanvas: "New canvas", untitledCanvas: "Untitled canvas", createCanvasFailed: "Could not create or open the canvas.",
  toggleToolbar: "Show/hide toolbar", collapseToolbar: "Collapse toolbar", expandToolbar: "Expand toolbar",
  hand: "Pan", select: "Box select", layoutLock: "Lock layout (L)", layoutUnlock: "Unlock layout (L)",
  atlasHome: "Spatial Atlas", locateInAtlas: "Locate in Spatial Atlas", openCanvasInAtlas: "Show canvas in Spatial Atlas",
  captureInNotestrand: "Capture thought in Notestrand",
  sticky: "Sticky note", shape: "Shape", insert: "Insert", draw: "Draw",
  undo: "Undo", redo: "Redo", scenes: "Scenes", search: "Search", more: "More",
  searchPlaceholder: "Search cards… (Enter to jump)",

  // Insert & card actions
  text: "Text", note: "Note", media: "Image or file", fromDevice: "From device", link: "Web link", group: "Group",
  urlPlaceholder: "https://", findNote: "Find a note", findMedia: "Find an image or file",
  color: "Color", noColor: "Default", plainCard: "Card",
  edit: "Edit", open: "Open", editDrawing: "Edit drawing",
  align: "Arrange", duplicate: "Duplicate", lock: "Lock", unlock: "Unlock",
  front: "Bring to front", back: "Send to back", delete: "Delete",
  connect: "Connect", resize: "Resize", ok: "OK", save: "Save", done: "Done", cancel: "Cancel",

  // Edges & arrangement
  lineStyle: "Line style", curve: "Curved", straight: "Straight", elbow: "Elbow",
  arrows: "Arrows", arrowNone: "No arrows", arrowEnd: "One arrow", arrowBoth: "Two arrows", label: "Label",
  alignLeft: "Align left", alignHCenter: "Align centers horizontally", alignRight: "Align right",
  alignTop: "Align top", alignVCenter: "Align centers vertically", alignBottom: "Align bottom",
  distributeH: "Distribute horizontally", distributeV: "Distribute vertically",
  arrangeTree: "Tree layout", arrangeColumn: "Ordered column layout",

  // Structured mind-map & note promotion
  createLinkedNote: "Create linked note", newLinkedNotePlaceholder: "Note title…",
  promoteToNote: "Promote card to .md note (Alt+P)", promoteFailed: "Could not promote card to note.",
  canvasNoteFallback: "Canvas note", noteSectionNotes: "Notes", noteSectionInsights: "Insights",
  promotedToNote: "Promoted to note: {name}",
  pastedOutlineCards: "Created {count} cards from outline",
  copiedOutlineCards: "Copied {count} cards as outline",
  clipboardWriteFailed: "Could not copy to clipboard.",

  // Drawing, scenes, viewport & export
  pen: "Pen", marker: "Marker", eraser: "Eraser", lasso: "Lasso", fingerDraw: "Draw with finger",
  drawLoadFailed: "Could not open drawing.", drawSaveFailed: "Could not save drawing.",
  importFailed: "Could not import file.",
  prevScene: "Previous scene", nextScene: "Next scene", addScene: "Add scene",
  scene: "Scene", sceneList: "All scenes", rename: "Rename", moveUp: "Move up", moveDown: "Move down",
  update: "Update to current view",
  fitAll: "Zoom to fit", zoom100: "Zoom to 100%", zoomSelection: "Zoom to selection",
  showGrid: "Show grid", snapGrid: "Snap to grid", snapObjects: "Snap to objects",
  exportSvg: "Export as SVG", exportPng: "Export as PNG", exportPdf: "Export as PDF",
  exported: "Exported", exportFailed: "Export failed.", emptyCanvas: "Nothing to export",

  // Summary cards & external connections
  toggleSummaryCardMode: "Toggle summary card mode",
  summaryCardView: "Summary card view", expandMarkdown: "Full note view",
  editSummary: "Edit summary", summaryFieldPlaceholder: "Edit {field}…",
  summaryUpdated: "Updated summary: {name}", summaryCleared: "Cleared summary: {name}",
  summarySaveFailed: "Could not update frontmatter summary.",
  externalLinksCount: "{count} external links",
  extRoleUp: "↑ Up", extRoleDown: "↓ Down", extRoleRelated: "↔ Related", extRoleMention: "○ Mentions",

  // Settings
  settingsSectionCards: "Cards and canvas",
  settingsSectionDrawing: "Drawing",
  settingsSectionPointer: "Pointer and trackpad",
  settingsDesktopPointer: "Desktop pointer and trackpad",
  settingsMouseGroup: "Mouse gestures",
  settingsFingerDraw: "Draw with finger",
  settingsGrid: "Show grid",
  settingsFolder: "Drawing folder",
  settingsFolderDesc: "Empty uses the attachment folder.",
  settingsMouse: "Touch gestures for mouse",
  settingsMouseDesc: "Drag any card directly with left click instead of native card interaction.",
  settingsWheelMode: "Wheel & trackpad mode",
  settingsWheelAuto: "Auto (trackpad pan / mouse wheel zoom)",
  settingsWheelTrackpad: "Trackpad first (two-finger pan)",
  settingsWheelMouse: "Mouse wheel first (zoom)",
  settingsDoubleClickBox: "Double-click empty to box-select",
  settingsMiddleClickPan: "Middle-click drag to pan",
  settingsRightClickPan: "Right-click drag to pan",
  settingsTrackpadAutoSelect: "Auto box-select on trackpad",
  settingsTrackpadAutoSelectDesc: "Single-finger drag on empty space selects; two-finger swipe pans.",
  settingsTrackpadFeel: "Trackpad feel",
  "feel-pg-linear-calm": "Linear · Calm", "feel-pg-linear-mac": "Linear · Mac",
  "feel-arch-damped": "Adaptive damping", "feel-pg-flight": "Flight", "feel-native": "Native",
  settingsTrackpadPanGain: "Trackpad pan speed",
  settingsSummaryCardMode: "Summary card mode",
  settingsSummaryCardModeDesc: "Show Markdown notes as title and summary.",
  settingsSummarySource: "Summary source",
  settingsSummarySourceFrontmatter: "Note property (frontmatter)",
  settingsSummarySourceHeading: "Specific heading",
  settingsSummarySourceBody: "First paragraph",
  settingsSummarySourceTitleOnly: "Title only",
  settingsSummaryField: "Bound property",
  settingsSummaryFieldCustom: "Custom…",
  settingsSummaryCustomFields: "Custom property name",
  settingsSummaryCustomFieldsDesc: "Comma-separated fallback list; edits update the matched property.",
  settingsSummaryHeadings: "Heading name",
  settingsSummaryHeadingsDesc: "Comma-separated heading names to match.",
  settingsSummaryFallback: "When empty",
  settingsSummaryFallbackFirstPara: "First paragraph",
  settingsSummaryFallbackHeading: "Specific heading",
  settingsSummaryFallbackEmpty: "Leave blank",
  settingsExternalLinksBadge: "External links badge on cards",
};

const zh: typeof en = {
  // Canvas & toolbar chrome
  newCanvas: "新建画布", untitledCanvas: "未命名画布", createCanvasFailed: "无法创建或打开画布。",
  toggleToolbar: "显示/隐藏工具条", collapseToolbar: "收起工具条", expandToolbar: "展开工具条",
  hand: "平移", select: "框选模式 (V)", layoutLock: "锁定布局 (L)", layoutUnlock: "解锁布局 (L)",
  atlasHome: "空间总图", locateInAtlas: "在空间地图中定位", openCanvasInAtlas: "在空间地图中查看画布",
  captureInNotestrand: "在 Notestrand 中记一条想法",
  sticky: "便签", shape: "形状", insert: "插入", draw: "绘图",
  undo: "撤销", redo: "重做", scenes: "场景", search: "搜索画布", more: "更多",
  searchPlaceholder: "搜索卡片… (Enter 定位)",

  // Insert & card actions
  text: "文本", note: "笔记", media: "图片或文件", fromDevice: "从设备导入", link: "网页链接", group: "编组",
  urlPlaceholder: "https://", findNote: "查找笔记", findMedia: "查找图片或文件",
  color: "颜色", noColor: "默认", plainCard: "卡片",
  edit: "编辑", open: "打开", editDrawing: "编辑绘图",
  align: "排列", duplicate: "复制", lock: "锁定", unlock: "解锁",
  front: "移到最前", back: "移到最后", delete: "删除",
  connect: "连接", resize: "调整大小", ok: "确定", save: "保存", done: "完成", cancel: "取消",

  // Edges & arrangement
  lineStyle: "线条样式", curve: "曲线", straight: "直线", elbow: "直角线",
  arrows: "箭头", arrowNone: "无箭头", arrowEnd: "单箭头", arrowBoth: "双箭头", label: "标签",
  alignLeft: "左对齐", alignHCenter: "水平居中", alignRight: "右对齐",
  alignTop: "顶端对齐", alignVCenter: "垂直居中", alignBottom: "底端对齐",
  distributeH: "水平等距", distributeV: "垂直等距",
  arrangeTree: "树形排布", arrangeColumn: "分列排布",

  // Structured mind-map & note promotion
  createLinkedNote: "新建关联笔记卡", newLinkedNotePlaceholder: "输入笔记标题…",
  promoteToNote: "转为 .md 笔记 (Alt+P)", promoteFailed: "转为笔记失败。",
  canvasNoteFallback: "画布笔记", noteSectionNotes: "记录", noteSectionInsights: "个人见解",
  promotedToNote: "已转为笔记：{name}",
  pastedOutlineCards: "已从大纲生成 {count} 张卡片",
  copiedOutlineCards: "已复制 {count} 张卡片的大纲",
  clipboardWriteFailed: "无法写入剪贴板。",

  // Drawing, scenes, viewport & export
  pen: "笔", marker: "荧光笔", eraser: "橡皮擦", lasso: "套索", fingerDraw: "用手指绘图",
  drawLoadFailed: "无法读取绘图文件。", drawSaveFailed: "保存绘图失败，当前笔迹已保留。",
  importFailed: "导入文件失败。",
  prevScene: "上一个场景", nextScene: "下一个场景", addScene: "添加场景",
  scene: "场景", sceneList: "全部场景", rename: "重命名", moveUp: "上移", moveDown: "下移",
  update: "更新为当前视图",
  fitAll: "缩放到全部", zoom100: "缩放到 100%", zoomSelection: "缩放到所选",
  showGrid: "显示网格", snapGrid: "吸附网格", snapObjects: "吸附对象",
  exportSvg: "导出为 SVG", exportPng: "导出为 PNG", exportPdf: "导出为 PDF",
  exported: "已导出", exportFailed: "导出画布失败。", emptyCanvas: "画布为空",

  // Summary cards & external connections
  toggleSummaryCardMode: "切换摘要卡片模式",
  summaryCardView: "切回摘要卡片", expandMarkdown: "展开正文",
  editSummary: "编辑简略说明", summaryFieldPlaceholder: "编辑 {field}…",
  summaryUpdated: "已更新「{name}」简略说明", summaryCleared: "已清除「{name}」简略说明",
  summarySaveFailed: "无法写入笔记 Frontmatter 简略说明。",
  externalLinksCount: "{count} 条外部连接",
  extRoleUp: "↑ 上级", extRoleDown: "↓ 下级", extRoleRelated: "↔ 相关", extRoleMention: "○ 引用",

  // Settings
  settingsSectionCards: "卡片与画布",
  settingsSectionDrawing: "手绘",
  settingsSectionPointer: "指针与触控板",
  settingsDesktopPointer: "桌面端指针与触控板",
  settingsMouseGroup: "鼠标手势",
  settingsFingerDraw: "用手指绘图",
  settingsGrid: "显示网格",
  settingsFolder: "绘图文件夹",
  settingsFolderDesc: "留空则使用附件文件夹。",
  settingsMouse: "鼠标使用触屏直操手势",
  settingsMouseDesc: "左键直接拖动任意卡片并接管点击，不再透传给原生编辑。",
  settingsWheelMode: "滚轮与触摸板模式",
  settingsWheelAuto: "自动识别（触摸板平移 / 滚轮缩放）",
  settingsWheelTrackpad: "触摸板优先（双指平移）",
  settingsWheelMouse: "鼠标滚轮优先（滚轮缩放）",
  settingsDoubleClickBox: "双击空白拖动框选",
  settingsMiddleClickPan: "中键拖动平移",
  settingsRightClickPan: "右键拖动平移",
  settingsTrackpadAutoSelect: "触摸板自动框选",
  settingsTrackpadAutoSelectDesc: "单指拖空白框选，双指滑动平移。",
  settingsTrackpadFeel: "触控板手感",
  "feel-pg-linear-calm": "线性 · 平稳", "feel-pg-linear-mac": "线性 · Mac",
  "feel-arch-damped": "自适应阻尼", "feel-pg-flight": "飞行", "feel-native": "原生",
  settingsTrackpadPanGain: "触摸板平移速度",
  settingsSummaryCardMode: "摘要卡片模式",
  settingsSummaryCardModeDesc: "将 Markdown 笔记节点显示为标题与简略说明。",
  settingsSummarySource: "摘要来源",
  settingsSummarySourceFrontmatter: "笔记属性 (Frontmatter)",
  settingsSummarySourceHeading: "指定标题小节",
  settingsSummarySourceBody: "正文首段",
  settingsSummarySourceTitleOnly: "仅显示标题",
  settingsSummaryField: "绑定属性",
  settingsSummaryFieldCustom: "自定义…",
  settingsSummaryCustomFields: "自定义属性名",
  settingsSummaryCustomFieldsDesc: "支持逗号分隔多个候选属性，编辑时原地写回命中项。",
  settingsSummaryHeadings: "标题名称",
  settingsSummaryHeadingsDesc: "支持逗号分隔多个候选标题。",
  settingsSummaryFallback: "为空时回退",
  settingsSummaryFallbackFirstPara: "正文首段",
  settingsSummaryFallbackHeading: "指定标题小节",
  settingsSummaryFallbackEmpty: "保持空白",
  settingsExternalLinksBadge: "卡片外部连接徽章",
};

export type I18nKey = keyof typeof en;

let lang: typeof en | null = null;

export function t(key: I18nKey): string {
  if (!lang) {
    let code = "en";
    try {
      code = getLanguage();
    } catch {
      code = "en";
    }
    lang = code.startsWith("zh") ? zh : en;
  }
  return lang[key];
}
