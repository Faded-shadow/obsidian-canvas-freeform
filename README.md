# Canvas Freeform

Freeform-style touch, trackpad, and lightweight whiteboarding enhancements for **Obsidian Canvas**. Built on top of native `.canvas` files with zero lock-in — disable the plugin anytime and your boards continue to open normally in Obsidian Canvas.

[中文说明](#中文说明)

---

## Highlights

- **Touch & Trackpad First**: Drag cards directly with one finger (no pre-selection required on mobile), long-press cards to multi-select, long-press empty space to marquee select, and always pan/zoom with two fingers. On desktop, automatically distinguishes trackpad two-finger pan/pinch from mouse wheel zoom, with 5 selectable trackpad feel presets.
- **Floating Toolbar & Selection Bar**: Collapsible bottom toolbar (Pan/Select, Sticky Note, Shapes, Insert, Draw, Undo/Redo, Scenes, Search `Ctrl+F`) and contextual selection bar (color, shape, line style, arrows, labels, lock, z-order, align & distribute, tree/column layout).
- **Quick Connectors & Shapes**: Four-direction connector handles around selected cards (tap to create and link, drag to connect), large resize handle, sticky notes, geometric shapes, and curved / straight / elbow connectors.
- **Lightweight Freehand Drawing**: Pen, marker/highlighter, eraser, and lasso (move & recolor), with optional finger drawing. Drawings are saved as standard SVG attachments and can be re-edited later.
- **Mind-Map Flow & Note Promotion**: Tree and ordered column layouts, copy/paste between outline text and canvas cards, and one-key promotion of draft text cards into `.md` notes (`Alt+P`).
- **Summary Cards & External Links**: Summary Card mode and the External Links badge are both on by default. In Settings → Canvas Freeform, choose how cards source their summary (frontmatter property defaulting to `summary` with preset/custom field choices, specific Markdown heading, pure first paragraph, or title-only compact cards) and configure empty-field fallback. Saving an inline summary edits the bound frontmatter property in place.
- **Scenes & Export**: Save and cycle through named viewport bookmarks (responsive across screen sizes), and export the full board or current selection to **PNG / SVG / PDF** next to the `.canvas` file. Non-image file cards show the filename only. PDF pages are rasterized JPEG images.
- **Standard `.canvas` Compatibility**: Extra metadata (`cpShape`, `cpSticky`, `cpLocked`, `cpDrawing`, `cpPath`) is stored in standard JSON Canvas unknown fields and preserved by native Canvas.
- **Zero Telemetry / 100% Local**: No external network requests, no analytics, works completely offline on desktop and mobile. Built-in English & Chinese UI (follows Obsidian language).

## Gestures & Shortcuts

| Action | Behavior |
|---|---|
| Default mode (Pan / Hand) | Drag empty space to pan; `H` / `V` switches between Pan and Box Select; `L` toggles layout lock |
| Drag card | Move directly with one finger or left-click |
| Marquee select | Box Select mode (`V`), `Shift` + drag, double-click-and-drag on empty space, or long-press empty space on touch |
| Pan & zoom | Two-finger pan/pinch on touch & trackpad, mouse wheel zoom, `Space` + drag, middle/right-click drag |
| Tap / Double-tap | Tap to select; double-tap card to edit; double-tap empty space to create a text card |
| Navigation | `Shift+1` zoom to fit, `Shift+2` zoom to selection, `Ctrl+0` zoom to 100%, `Ctrl+F` search cards |
| Mind map | With one card selected, press `Tab` for a child or `Shift+Enter` or <kbd>\</kbd> for a sibling |
| Inline editing | `Tab` adds a child outside list lines. `Ctrl+Enter` (Mac ⌘+Enter) finishes editing and adds a sibling |
| Promote | `Alt+P` converts a selected text card to a Markdown (`.md`) note |
| Cut connectors | Hold `X` and drag the left mouse button across connectors to delete them |

## Installation

### From Obsidian Community Plugins
Once approved in the directory, open **Settings → Community plugins → Browse**, search for **Canvas Freeform**, then click **Install** and **Enable**.

### Manual Installation
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest GitHub Release.
2. Copy them into your vault's `.obsidian/plugins/canvas-freeform/` folder.
3. Reload Obsidian and enable **Canvas Freeform**.

## Building from Source

```bash
npm install
npm run check   # run unit tests, architecture checks, typecheck, and production build
```

---

## 中文说明

**Canvas Freeform** 是一款参考 Apple 无边记（Freeform）交互的 Obsidian Canvas 增强插件，重点改善移动端触屏与桌面触控板体验。所有数据仍保存在标准 `.canvas` 文件中，关闭插件后原生 Canvas 照常打开，零数据锁定。

### 核心功能

- **移动端与触控板原生手感**：单指直接拖动卡片（无需先选中）、长按卡片多选、长按空白框选、双指始终导航缩放；桌面端自动识别触控板双指平移/捏合与鼠标滚轮缩放，提供 5 种触控板手感预设。
- **底部工具条与选中浮动条**：可收起的底部工具条（平移/框选、便签、形状、插入、绘图、撤销/重做、场景、画布内搜索 `Ctrl+F`）及选中浮动操作栏（配色、形状、连线样式、箭头、标签、锁定、层级、对齐/等距分布）。
- **四向快速连线与形状**：选中卡片四周出现连接手柄（点按新建并连线、拖拽连线）、右下角大号缩放手柄，支持曲线/直线/直角折线、便签与多种几何形状。
- **轻量自由手绘**：笔、荧光笔、橡皮擦、套索（移动、改色），可选手指绘图；保存为标准 SVG 附件卡片并支持再次编辑。
- **结构化思维流与笔记晋升**：支持树状布局与有序纵列布局、大纲文本与画布卡片互转剪贴板、`Alt+P` 一键将草稿卡片晋升为 `.md` 笔记。
- **摘要卡片与外链角标**：摘要卡片模式和外链角标默认开启。在「设置 → Canvas Freeform」中可自由选择摘要来源（笔记 Frontmatter 属性，默认绑定 `summary` 并支持预设或自定义属性名、指定 Markdown 标题小节、纯正文首段、或仅显示标题的紧凑模式）与空值回退策略；保存卡片摘要会原地写回所绑定的属性字段。
- **场景视野与多格式导出**：保存多个自适应屏幕的视野书签并一键切换；支持导出 PNG / SVG / PDF（选中内容时仅导出所选），文件保存在 `.canvas` 所在目录。非图片文件卡片仅显示文件名，PDF 每页均为栅格化的 JPEG 图像。
- **100% 本地离线**：无任何网络请求与遥测，自动跟随 Obsidian 界面语言切换中英文。

### 编辑快捷键

- 选中一张卡片后，按 `Tab` 添加子卡片，按 `Shift+Enter` 或 <kbd>\</kbd> 添加同级卡片。
- 编辑卡片时，在非列表行按 `Tab` 添加子卡片。按 `Ctrl+Enter`（Mac 上为 ⌘+Enter）结束编辑并添加同级卡片。
- 按 `Alt+P` 将选中的文本卡片转为 `.md` 笔记。
- 按住 `X`，用鼠标左键拖过连线即可删除连线。

### 从 Obsidian 社区插件安装（待商店上架）

上架后，打开「设置 → 社区插件 → 浏览」，搜索 **Canvas Freeform**，安装并启用。

### 本地构建

```bash
npm install
npm run check   # 运行单元测试、架构检查、类型检查并输出 main.js
```

## License

MIT © [Faded-shadow](https://github.com/Faded-shadow)
