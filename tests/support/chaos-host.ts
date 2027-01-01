import type { App } from "obsidian";
import type { Canvas, CanvasNode, CanvasEdge } from "../../src/canvas-types";

type Fields = Record<string, unknown>;
type Action = () => void;
type Delivery = "sync" | "microtask" | "delayed" | "during-next-read";
const noop = () => {};

class Events {
  listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  on = (name: string, fn: (...args: unknown[]) => void) => {
    const set = this.listeners.get(name) ?? new Set();
    this.listeners.set(name, set);
    set.add(fn);
    return () => set.delete(fn);
  };
  trigger = (name: string, ...args: unknown[]) => {
    for (const fn of this.listeners.get(name) ?? []) fn(...args);
  };
  addEventListener = this.on;
  removeEventListener = (name: string, fn: Action) => this.listeners.get(name)?.delete(fn);
}

export class FileRef {
  stat = { mtime: 0, ctime: 0, size: 0 };
  constructor(public path: string) {}
  get name() { return this.path.split("/").pop()!; }
  get basename() { return this.name.replace(/\.[^.]*$/, ""); }
  get extension() { return this.name.slice(this.basename.length + 1); }
}

class Plugin {
  refs: Action[] = [];
  constructor(public app: ChaosHost["runtime"]) {}
  registerEvent(ref: Action) { this.refs.push(ref); }
  addCommand = noop;
  addSettingTab = noop;
  async loadData() { return JSON.parse(this.app.host.data); }
  async saveData(value: unknown) { this.app.host.data = JSON.stringify(value); }
  unload() {
    (this as unknown as { onunload(): void }).onunload();
    this.refs.splice(0).forEach(fn => fn());
  }
}

export const obsidian = {
  Plugin, TFile: FileRef, Notice: class {}, Modal: class {}, PluginSettingTab: class {},
  Setting: class {}, FuzzySuggestModal: class {}, addIcon: noop, setIcon: noop,
  getIcon: () => true, getLanguage: () => "en", requireApiVersion: () => true,
  normalizePath: (s: string) => s.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, ""),
  arrayBufferToBase64: (b: ArrayBuffer) => Buffer.from(b).toString("base64"),
};

// Flat YAML mappings with plain or quoted scalars and flow collections.
// Keep unrelated lines (including comments and nested values) verbatim.
export function frontmatter(raw: string) {
  const match = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(raw);
  const header = match?.index === 0 ? match : null;
  const body = raw.slice(header?.[0].length ?? 0);
  const lines = header ? header[1].split(/\r?\n/).slice(0, -1) : [];
  const fields: Fields = Object.create(null);
  const indexes = new Map<string, number>();
  lines.forEach((line, i) => {
    const m = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!m) return;
    indexes.set(m[1], i);
    try { fields[m[1]] = JSON.parse(m[2]); }
    catch { fields[m[1]] = m[2].replace(/^'(.*)'$/, "$1"); }
  });
  const before = { ...fields };
  function render() {
    for (const [key, index] of indexes) if (!(key in fields)) delete lines[index];
    for (const [key, value] of Object.entries(fields)) {
      if (value !== before[key]) lines[indexes.get(key) ?? lines.length] = key + ": " + JSON.stringify(value);
    }
    return ["---", ...lines.filter(line => line !== undefined), "---", body].join(raw.includes("\r\n") ? "\r\n" : "\n");
  }
  return { fields, body, render };
}

class Browser extends Events {
  seq = 0;
  frames = new Map<number, (time: number) => void>();
  time = 0;
  timers = new Map<number, Action>();
  requestAnimationFrame = (fn: (time: number) => void) => { this.frames.set(++this.seq, fn); return this.seq; };
  cancelAnimationFrame = (id: number) => this.frames.delete(id);
  setTimeout = (fn: Action) => { this.timers.set(++this.seq, fn); return this.seq; };
  clearTimeout = (id: number) => this.timers.delete(id);
  frame() {
    this.time += 16;
    for (const [id, fn] of [...this.frames]) if (this.frames.delete(id)) fn(this.time);
  }
  getComputedStyle = () => ({ visibility: "visible" });
  moment = () => ({ format: () => "20250101-121212" });
}

class Dom extends Events {
  classes = new Set<string>();
  dataset: Fields = {};
  children: Dom[] = [];
  parent?: Dom;
  props = new Map<string, string>();
  style = {
    setProperty: (k: string, v: string) => this.props.set(k, v),
    getPropertyValue: (k: string) => this.props.get(k) ?? "",
  };
  isConnected = true;
  offsetHeight = 44;
  clientWidth = 800;
  clientHeight = 600;
  doc: Dom;
  constructor(public win: Browser, doc?: Dom) { super(); this.doc = doc ?? this; }
  get ownerDocument() { return this.doc; }
  createElement = () => new Dom(this.win, this.doc);
  createElementNS = this.createElement;
  createDiv(options?: { cls?: string }) {
    const el = this.createElement();
    if (options?.cls) el.addClass(...options.cls.split(" "));
    return this.appendChild(el);
  }
  createSvg(_tag: string, options?: { cls?: string }) {
    return this.createDiv(options);
  }
  createSpan = this.createDiv;
  createEl(_tag: string, options?: { cls?: string }) { return this.createDiv(options); }
  appendChild(el: Dom) { el.parent = this; this.children.push(el); return el; }
  prepend(el: Dom) { el.parent = this; this.children.unshift(el); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  empty() { this.children = []; }
  addClass(...names: string[]) { names.forEach(n => this.classes.add(n)); }
  removeClass(...names: string[]) { names.forEach(n => this.classes.delete(n)); }
  toggleClass(name: string, on: boolean) { if (on) this.addClass(name); else this.removeClass(name); }
  hasClass(name: string) { return this.classes.has(name); }
  setAttribute(key: string, v: string) { if (key === "class") this.addClass(v); }
  setAttr = this.setAttribute;
  setText = noop;
  hide = noop;
  show = noop;
  setPointerCapture = noop;
  focus = noop;
  blur = noop;
  closest(sel: string) { return sel.includes("workspace-leaf") ? this : null; }
  querySelector(sel: string) { return this.children.find(c => c.hasClass(sel.split(".").pop()!)) ?? null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { top: 0, left: 0, bottom: 600, width: 800, height: 600 }; }
  getContext() { return { fillRect: noop, drawImage: noop, scale: noop }; }
  toBlob(fn: (b: Blob) => void, type: string) { fn(new Blob(["pixels"], { type })); }
}

export class ChaosHost {
  data = "{}";
  atlas = false;
  reveals: string[] = [];
  files = new Map<string, string | ArrayBuffer>();
  mtimes = new Map<string, number>();
  registry = new Map<string, FileRef>();
  folders = new Set<string>();
  mode: Delivery = "sync";
  delayed: Action[] = [];
  onRead: Action[] = [];
  interrupt?: { op: string; run: Action };
  delay?: (op: string) => Promise<void>;
  private tick = 0;
  private events = new Events();
  win = new Browser();
  doc = new Dom(this.win);
  clipboard = "";
  globals = {
    window: this.win, document: this.doc, Element: Dom, HTMLElement: Dom,
    createEl: () => this.doc.createElement(),
    navigator: { clipboard: { writeText: async (s: string) => { this.clipboard = s; } } },
    Image: class { onload = noop; set src(_url: string) { queueMicrotask(this.onload); } },
  };
  constructor() { this.doc.createDiv({ cls: "mobile-navbar" }); }

  private async pause(op: string) {
    if (this.delay) await this.delay(op);
    if (this.interrupt?.op === op) {
      const { run } = this.interrupt;
      this.interrupt = undefined;
      run();
    }
    if (op === "read" || op === "process") this.onRead.splice(0).forEach(fn => fn());
  }
  flush() { this.delayed.splice(0).forEach(fn => fn()); }
  private emit(name: string, f: FileRef, old?: string) {
    const deliver = () => {
      this.events.trigger(name, f, old);
      if (name !== "delete") this.metadata.trigger("changed", f, this.files.get(f.path), this.metadata.getFileCache(f));
      this.metadata.trigger("resolved");
    };
    if (this.mode === "sync") deliver();
    else if (this.mode === "microtask") queueMicrotask(deliver);
    else (this.mode === "delayed" ? this.delayed : this.onRead).push(deliver);
  }
  text(path: string) {
    const value = this.files.get(path);
    if (value === undefined) throw Error("Missing " + path);
    return typeof value === "string" ? value : new TextDecoder().decode(value);
  }
  private write(file: FileRef, value: string | ArrayBuffer) {
    const path = file.path;
    if (this.registry.get(path) !== file) throw Error("Stale file " + path);
    this.files.set(path, value);
    this.mtimes.set(path, ++this.tick);
    file.stat.mtime = this.tick;
    file.stat.ctime ||= this.tick;
    file.stat.size = typeof value === "string" ? Buffer.byteLength(value) : value.byteLength;
  }
  seed(path: string, value: string | ArrayBuffer) {
    if (this.files.has(path) || this.folders.has(path)) throw Error("Collision " + path);
    const f = new FileRef(path);
    this.registry.set(path, f);
    this.write(f, value);
    return f;
  }
  private async create(path: string, value: string | ArrayBuffer) {
    await this.pause(typeof value === "string" ? "create" : "createBinary");
    const file = this.seed(path, value);
    this.emit("create", file);
    return file;
  }
  metadata = Object.assign(new Events(), {
    resolvedLinks: {},
    getFileCache: (f: FileRef) => ({ frontmatter: f.extension === "md" && this.files.has(f.path) ? frontmatter(this.text(f.path)).fields : {} }),
    getFirstLinkpathDest: (p: string) => this.registry.get(p) ?? null,
  });
  vault = {
    on: this.events.on,
    getAbstractFileByPath: (p: string) => this.registry.get(p) ?? (this.folders.has(p) ? { path: p } : null),
    getFileByPath: (p: string) => this.registry.get(p) ?? null,
    getFiles: () => [...this.registry.values()],
    createFolder: async (path: string) => { this.folders.add(path); },
    create: (p: string, s: string) => this.create(p, s),
    createBinary: (p: string, b: ArrayBuffer) => this.create(p, b.slice(0)),
    read: async (f: FileRef) => { await this.pause("read"); return this.text(f.path); },
    cachedRead: async (f: FileRef): Promise<string> => this.vault.read(f),
    readBinary: async (f: FileRef) => {
      await this.pause("read");
      const v = this.files.get(f.path);
      return v instanceof ArrayBuffer ? v.slice(0) : new TextEncoder().encode(this.text(f.path)).buffer;
    },
    modify: async (f: FileRef, s: string) => {
      await this.pause("modify");
      this.write(f, s);
      this.emit("modify", f);
    },
    process: async (f: FileRef, transform: (s: string) => string) => {
      await this.pause("process");
      const next = transform(this.text(f.path));
      this.write(f, next);
      this.emit("modify", f);
      return next;
    },
    delete: async (f: FileRef) => {
      await this.pause("delete");
      this.registry.delete(f.path);
      this.files.delete(f.path);
      this.mtimes.delete(f.path);
      this.emit("delete", f);
    },
    rename: async (f: FileRef, path: string) => {
      await this.pause("rename");
      if (this.files.has(path)) throw Error("Collision");
      const old = f.path;
      this.files.set(path, this.files.get(old)!);
      this.mtimes.set(path, f.stat.mtime);
      this.registry.set(path, f);
      this.files.delete(old);
      this.registry.delete(old);
      this.mtimes.delete(old);
      f.path = path;
      this.emit("rename", f, old);
    },
    adapter: {
      exists: async (p: string) => this.files.has(p) || this.folders.has(p),
      read: async (p: string) => { await this.pause("read"); return this.text(p); },
      write: async (p: string, s: string): Promise<void> => {
        const f = this.registry.get(p);
        if (f) await this.vault.modify(f, s);
        else await this.create(p, s);
      },
      stat: async (p: string) => this.registry.has(p) ? { type: "file", ...this.registry.get(p)!.stat } : null,
    },
  };
  leaves: { view: LiveBoard["view"] }[] = [];
  workspace = Object.assign(new Events(), {
    getLeavesOfType: () => this.leaves,
    getMostRecentLeaf: () => this.leaves[0],
    getActiveFile: () => this.leaves[0]?.view.file,
    onLayoutReady: (fn: Action) => fn(),
    getLeaf: () => ({ openFile: async (file: FileRef) => { this.open(file); } }),
    revealLeaf: noop,
  });
  runtime = {
    host: this, vault: this.vault, workspace: this.workspace, metadataCache: this.metadata,
    plugins: { getPlugin: (id: string) => id === "spatial-atlas" && this.atlas ?
      { revealPath: async (p: string) => { this.reveals.push(p); return true; } } : undefined },
    fileManager: {
      getNewFileParent: () => ({ path: "/" }),
      getAvailablePathForAttachment: async (name: string) => {
        await this.pause("attachment");
        let p = name;
        for (let i = 1; this.files.has(p); i++) p = name.replace(/(\.[^.]+)?$/, " " + i + "$1");
        return p;
      },
      processFrontMatter: async (f: FileRef, fn: (fields: Fields) => void) =>
        this.vault.process(f, raw => { const fm = frontmatter(raw); fn(fm.fields); return fm.render(); }),
    },
  };
  app = this.runtime as unknown as App;
  wrapEdges(onCall: Action) {
    const previous = LiveEdge.prototype.updatePath;
    return LiveEdge.prototype.updatePath = function() { onCall(); previous.call(this); };
  }
  open(file: FileRef): LiveBoard {
    const board = new LiveBoard(this, file);
    this.leaves = [{ view: board.view }];
    this.workspace.trigger("layout-change");
    return board;
  }
  save(f: FileRef, raw: string) { this.write(f, raw); this.emit("modify", f); }
}

type RecordData = Fields & { id: string };
export class LiveEdge {
  updatePath() {}
  render() { this.updatePath(); }
}

export class LiveBoard {
  nodes = new Map<string, CanvasNode>();
  edges = new Map<string, CanvasEdge>();
  selection = new Set<CanvasNode | CanvasEdge>();
  seq = 0;
  saves = 0;
  x = 0;
  y = 0;
  scale = 1;
  get zoom() { return Math.log2(this.scale); }
  canvas = this as unknown as Canvas;
  wrapperEl: Dom;
  view: { file: FileRef; contentEl: Dom; canvas: Canvas };
  extra: Fields = {};
  constructor(readonly host: ChaosHost, file: FileRef) {
    this.wrapperEl = host.doc.createElement();
    this.view = { file, contentEl: host.doc.createElement(), canvas: this.canvas };
    this.importData(JSON.parse(host.text(file.path)));
  }
  setViewport(x: number, y: number, zoom: number) { this.x = x; this.y = y; this.scale = 2 ** zoom; }
  selectOnly(n: CanvasNode) { this.selection.clear(); this.selection.add(n); }
  deselectAll() { this.selection.clear(); }
  updateSelection(fn: Action) { fn(); }
  addNode(n: CanvasNode) { this.nodes.set(n.id, n); return n; }
  removeNode(n: CanvasNode) {
    this.nodes.delete(n.id);
    this.selection.delete(n);
    for (const e of this.edges.values()) if (e.from.node === n || e.to.node === n) this.removeEdge(e);
  }
  addEdge(e: CanvasEdge) { this.edges.set(e.id, e); }
  removeEdge(e: CanvasEdge) { this.edges.delete(e.id); this.selection.delete(e); }
  private node(d: RecordData) {
    const { id, type, x, y, width, height, text, file, color, ...unknownData } = d;
    const node = {
      id, x, y, width, height, text, color, unknownData,
      file: this.host.registry.get(String(file)), nodeEl: this.host.doc.createElement(),
      startEditing: noop, setColor(v: string) { this.color = v; },
      getData() { return { id, type, x: this.x, y: this.y, width: this.width, height: this.height,
        color: this.color, text: this.text, file: this.file?.path, ...this.unknownData }; },
      getBBox() { return { minX: this.x, minY: this.y, maxX: Number(this.x) + Number(this.width), maxY: Number(this.y) + Number(this.height) }; },
      moveTo(p: Fields) { Object.assign(this, p); },
      moveAndResize(p: Fields) { Object.assign(this, p); },
    };
    return this.addNode(node as unknown as CanvasNode);
  }
  private localId() {
    let id: string;
    do { id = "local" + ++this.seq; } while (this.nodes.has(id) || this.edges.has(id));
    return id;
  }
  createTextNode(o: { pos: Fields; size: Fields; text: string }) {
    return this.node({ id: this.localId(), type: "text", ...o.pos, ...o.size, text: o.text });
  }
  createFileNode(o: { pos: Fields; size: Fields; file: FileRef }) {
    return this.node({ id: this.localId(), type: "file", ...o.pos, ...o.size, file: o.file.path });
  }
  importData(data: Fields & { nodes?: RecordData[]; edges?: RecordData[] }, replace = false) {
    const { nodes = [], edges = [], ...extra } = data;
    this.extra = replace ? extra : { ...this.extra, ...extra };
    if (replace) { this.nodes.clear(); this.edges.clear(); this.selection.clear(); }
    for (const d of nodes) this.node(d);
    for (const d of edges) {
      const { id, fromNode, toNode, fromSide, toSide, fromEnd, toEnd, label, color, ...unknownData } = d;
      const edge = Object.assign(new LiveEdge(), {
        id, label, color, unknownData,
        from: { node: this.nodes.get(String(fromNode)), side: fromSide, end: fromEnd },
        to: { node: this.nodes.get(String(toNode)), side: toSide, end: toEnd },
        lineGroupEl: this.host.doc.createElement(), lineEndGroupEl: this.host.doc.createElement(),
        path: { display: this.host.doc.createElement(), interaction: this.host.doc.createElement() },
        getData() { return { ...d, ...this.unknownData }; },
      });
      this.addEdge(edge as unknown as CanvasEdge);
    }
  }
  getData() {
    return { ...this.extra, nodes: [...this.nodes.values()].map(n => n.getData()),
      edges: [...this.edges.values()].map(e => e.getData()) };
  }
  requestSave() { this.saves++; this.host.save(this.view.file, JSON.stringify(this.getData())); }
}
