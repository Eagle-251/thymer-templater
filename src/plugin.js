/*
 * Templater for Thymer: collection templates powered by Knap (https://knap.md).
 *
 * A template is an ordinary page in the templates collection (custom.templatesCollection,
 * default "Templates"). Its "For collection" property names the collection it applies to,
 * by name or guid. When this client creates a page in that collection, the template is
 * rendered with Knap and written into the new page.
 *
 * Code-block templates (recommended): the template is one code block whose first line is
 * {# template #}. Everything else on the template page is free documentation. Tasks inside
 * the block stay plain text, so Thymer does not track them, and the editor cannot turn
 * underscores into italics. The block holds Obsidian-style text:
 *   ---                 optional frontmatter:
 *   title: ...            sets the page title
 *   Key: value            sets the property with that name ([a, b] for multi-value)
 *   ---
 *   markdown body       two spaces or a tab per nesting level
 *   ?query <expr>       a live query block
 *
 * Whole-page templates (fallback, when no marked block exists): the whole page is the
 * template, and an optional leading ```yaml code block is the frontmatter.
 *
 * Variables: title, date/now (local ISO datetime), today, time, collection, user, guid.
 * The prompt filter asks for a value in a pop-up: {{ "Relationship" | prompt }}.
 *
 * Cost: nothing is parsed or compiled at startup beyond this file. The template index is
 * built when the app is idle, listeners are scoped to templated collections, and Knap
 * (embedded below as text) is compiled the first time a template is rendered.
 */

const KNAP_SOURCE = /*__KNAP_SOURCE__*/ null;

// Nesting depth travels through Knap as leading U+2063 characters: Knap trims ordinary
// whitespace at the start of each loop iteration, but leaves these alone.
const IND = '⁣', INDS = /^[ ⁣]*/;
const FOR_FIELD = 'For collection';

const PROMPT_CSS = `
.tpl-prompt{position:fixed;inset:0;z-index:100000;box-sizing:border-box;display:flex;align-items:flex-start;justify-content:center;padding:12px;padding-top:15vh;background:var(--overlay-bg,rgba(0,0,0,.4))}
.tpl-prompt-box{width:min(420px,100%);max-height:100%;overflow:hidden;box-sizing:border-box;display:flex;flex-direction:column;gap:10px;padding:16px;border-radius:10px;
  background:var(--cmdpal-bg-color,var(--panel-bg-color,#fff));color:var(--cmdpal-fg-color,var(--text-default,#111));
  border:1px solid var(--cmdpal-border-color,transparent);box-shadow:var(--cmdpal-box-shadow,var(--shadow-dialog,0 10px 40px rgba(0,0,0,.3)))}
.tpl-prompt-label{font-weight:600}
.tpl-prompt-input{font:inherit;color:inherit;background:var(--input-bg-color,transparent);border:var(--input-border,1px solid rgba(127,127,127,.5));border-radius:6px;padding:8px 10px;outline:none}
.tpl-prompt-input:focus{border:var(--input-border-focus,1px solid rgba(127,127,127,.9))}
.tpl-prompt-hint{font-size:var(--text-size-small,.9em);color:var(--text-muted,inherit);min-height:1.3em}
.tpl-prompt-hint.is-bad{opacity:.7;font-style:italic}
.tpl-prompt-list{flex:1 1 auto;max-height:40vh;overflow:auto;display:flex;flex-direction:column}
.tpl-prompt-option{flex:none;padding:.45em .7em;line-height:1.4;border-radius:6px;cursor:pointer}
.tpl-prompt-option.is-hidden{display:none}
.tpl-prompt-option:hover{background:var(--cmdpal-hover-bg-color,rgba(127,127,127,.2))}
.tpl-prompt-option.is-sel{background:var(--cmdpal-selected-bg-color,rgba(127,127,127,.3));color:var(--cmdpal-selected-fg-color,inherit)}
.tpl-prompt-buttons{display:flex;justify-content:flex-end;gap:8px}
.tpl-prompt-buttons button{font:inherit;cursor:pointer;border-radius:6px;padding:6px 14px;
  background:var(--button-bg-color,rgba(127,127,127,.15));color:var(--button-fg-color,inherit);border:1px solid var(--button-border-color,transparent)}
.tpl-prompt-buttons button:hover{background:var(--button-bg-hover-color,rgba(127,127,127,.25))}
.tpl-prompt-buttons button.primary{background:var(--button-primary-bg-color,rgba(127,127,127,.35));color:var(--button-primary-fg-color,inherit);border-color:var(--button-primary-border-color,transparent)}
`;

class Plugin extends AppPlugin {
  onLoad() {
    this._subs = [];          // record.created listeners for templated collections
    this._metaSubs = [];      // listeners on the templates collection itself
    this._map = new Map();    // target collection guid -> template record guid
    this._done = new Set();   // records already handled (guards duplicate events)
    this._engine = null;      // Knap engine, built on first use
    const custom = (this.getConfiguration() || {}).custom || {};
    this._tplName = custom.templatesCollection || 'Templates';
    this._debug = !!custom.debug;
    this._dateOrderSetting = custom.dateOrder || '';
    this._cmds = [
      this.ui.addCommandPaletteCommand({ label: 'Templater: apply collection template to this page', icon: 'ti-template', onSelected: () => this._applyToActive() }),
      this.ui.addCommandPaletteCommand({ label: 'Templater: set up the templates collection', icon: 'ti-template', onSelected: () => this._setup() }),
    ];
    this._metaSubs.push(this.events.on('reload', () => this._schedule()));
    this._idle = (window.requestIdleCallback || setTimeout)(() => this._index(), { timeout: 2000 });
  }

  // Must be safe in any state: Thymer's install dialog can unload a plugin it never loaded.
  onUnload() {
    clearTimeout(this._reindexTimer);
    if (this._idle) (window.cancelIdleCallback || clearTimeout)(this._idle);
    for (const id of [...(this._subs || []), ...(this._metaSubs || [])]) this.events.off(id);
    this._subs = []; this._metaSubs = [];
    for (const c of this._cmds || []) if (c && c.remove) c.remove();
    this._cmds = [];
    for (const finish of [...(this._prompts || [])]) finish(null); // close open prompts
  }

  _schedule() {
    clearTimeout(this._reindexTimer);
    this._reindexTimer = setTimeout(() => this._index(), 500);
  }

  async _findTemplatesCollection() {
    const cols = await this.data.getAllCollections();
    const want = this._tplName.trim().toLowerCase();
    return { cols, tplCol: cols.find((c) => c.getName().trim().toLowerCase() === want || c.getGuid() === this._tplName) || null };
  }

  async _index() {
    const t0 = performance.now();
    const { cols, tplCol } = await this._findTemplatesCollection();
    const byName = new Map(), byGuid = new Map();
    for (const c of cols) { byName.set(c.getName().trim().toLowerCase(), c); byGuid.set(c.getGuid(), c); }
    for (const id of this._subs) this.events.off(id);
    this._subs = []; this._map.clear();
    if (!tplCol) { this._log('templates collection not found:', this._tplName); return; }
    if (this._tplGuid !== tplCol.getGuid()) {
      this._tplGuid = tplCol.getGuid();
      for (const id of this._metaSubs.splice(1)) this.events.off(id); // keep 'reload'
      const opts = { collection: this._tplGuid };
      this._metaSubs.push(this.events.on('record.created', () => this._schedule(), opts));
      this._metaSubs.push(this.events.on('record.updated', (ev) => { if (ev.properties || ev.trashed != null) this._schedule(); }, opts));
    }
    for (const r of await tplCol.getAllRecords()) {
      const target = (r.text(FOR_FIELD) || '').trim();
      if (!target) continue;
      const col = byName.get(target.toLowerCase()) || byGuid.get(target);
      if (!col || col.getGuid() === this._tplGuid) continue;
      this._map.set(col.getGuid(), r.guid);
    }
    for (const colGuid of this._map.keys()) {
      this._subs.push(this.events.on('record.created', (ev) => this._onCreated(ev), { collection: colGuid }));
    }
    this._log('indexed', this._map.size, 'template(s) in', (performance.now() - t0).toFixed(1), 'ms');
  }

  // Create (or complete) the templates collection: a "For collection" text property.
  async _setup() {
    try {
      let { tplCol } = await this._findTemplatesCollection();
      const created = !tplCol;
      if (created) {
        tplCol = await this.data.createCollection();
        if (!tplCol) return this._toast('Could not create a collection.');
      }
      const conf = tplCol.getConfiguration();
      const fields = conf.fields || [];
      if (!fields.some((f) => (f.label || '').toLowerCase() === FOR_FIELD.toLowerCase())) {
        fields.push({ id: 'for_collection', label: FOR_FIELD, type: 'text', icon: 'ti-folder', many: false, read_only: false, active: true });
      }
      const next = { ...conf, fields, page_field_ids: [...new Set([...(conf.page_field_ids || []), 'for_collection'])] };
      if (created) Object.assign(next, { name: this._tplName, icon: 'ti-template', item_name: 'Template',
        description: 'Each page is a template for the collection named in "For collection". See the Templater plugin README.' });
      if (!(await tplCol.saveConfiguration(next))) return this._toast('Could not save the templates collection settings.');
      this._toast(created ? `Created the "${this._tplName}" collection. Add a page, set "${FOR_FIELD}", and put the template in a code block starting with {# template #}.`
                          : `"${this._tplName}" is ready: it has a "${FOR_FIELD}" property.`);
      this._schedule();
    } catch (e) { this._fail(e); }
  }

  _onCreated(ev) {
    if (!ev.source || !ev.source.isLocal) return;     // only the creating client applies templates
    if (this._done.has(ev.recordGuid)) return;
    const tplGuid = this._map.get(ev.collectionGuid);
    if (!tplGuid) return;
    this._done.add(ev.recordGuid);
    const record = ev.getRecord();
    if (record) this._apply(record, ev.collectionGuid, tplGuid, true).catch((e) => this._fail(e));
  }

  async _applyToActive() {
    const panel = this.ui.getActivePanel();
    const record = panel && panel.getActiveRecord && panel.getActiveRecord();
    if (!record) return this._toast('Open a page first.');
    if (!this._tplGuid) await this._index();
    const colGuid = this._collectionOf(record);
    const tplGuid = colGuid && this._map.get(colGuid);
    if (!tplGuid) return this._toast('No template is set up for this collection.');
    await this._apply(record, colGuid, tplGuid, false).catch((e) => this._fail(e));
  }

  _collectionOf(record) {
    try { const c = record.prop('Collection'); const v = c && c.choice(); if (v) return v; } catch (e) {}
    return null;
  }

  async _apply(record, colGuid, tplGuid, onlyIfEmpty) {
    const t0 = performance.now();
    const tpl = this.data.getRecord(tplGuid);
    if (!tpl) return;
    if (onlyIfEmpty) {
      const existing = await record.getLineItems(false);
      if (existing.some((li) => li.segments && li.segments.length)) return; // duplicated/moved page: leave it alone
    }
    const source = this._templateSource(await tpl.getLineItems(false), tplGuid);
    const col = this.data.getPluginByGuid(colGuid);
    const ctx = this._asker(col);
    const output = await this._render(source, this._variables(record, col), ctx);
    if (onlyIfEmpty && ctx.asked()) {
      // The page sat open while the questions were answered: do not write over anything typed into it.
      const now = await record.getLineItems(false);
      if (now.some((li) => li.segments && li.segments.length)) return this._toast('The page changed while you answered, so the template was not applied.');
    }
    const { front, body } = this._splitFrontmatter(output);
    const warnings = this._applyFront(record, col, front);
    if (body.trim()) await this._writeBody(record, body.replace(/^\n+|\s+$/g, ''));
    if (warnings.length) this._toast(warnings.join('\n'));
    this._log('applied template to', record.guid, 'in', (performance.now() - t0).toFixed(1), 'ms');
  }

  _variables(record, col) {
    const now = new Date(), p = (n) => String(n).padStart(2, '0');
    const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
    const time = `${p(now.getHours())}:${p(now.getMinutes())}`;
    const iso = `${today}T${time}:${p(now.getSeconds())}`;
    const users = this.data.getActiveUsers();
    const user = users.length === 1 ? users[0].getDisplayName() : '';
    const name = record.getName();
    return { title: name || null, date: iso, now: iso, today, time,
             collection: col ? col.getName() : '', user, guid: record.guid };
  }

  async _render(source, variables, context) {
    if (!this._engine) {
      const K = this._loadKnap();
      const f = K.standardFilters;
      // Underscore-free aliases: Thymer's editor can turn _x_ into italics while you type.
      const alias = {};
      for (const k of Object.keys(f)) if (k.includes('_')) alias[k.replace(/_/g, '')] = f[k];
      // {{ "Label" | prompt }} asks while the template renders (Knap waits for async filters).
      const prompt = (value, param, c) => (c && c.context && c.context.ask ? c.context.ask(value, param, c.rawArguments) : '');
      this._engine = K.createEngine({ filters: { ...f, ...alias, prompt } });
    }
    const res = await this._engine.render(source, { variables, context });
    if (res.errors && res.errors.length) {
      throw new Error('Template error: ' + res.errors.map((e) => (e.line ? `line ${e.line}: ` : '') + (e.message || String(e))).join('; '));
    }
    return res.output;
  }

  // Knap + dayjs (MIT) are embedded as source text by the build, and compiled on first use.
  _loadKnap() {
    if (!KNAP_SOURCE) throw new Error('Templater: this build has no Knap engine. Use dist/plugin.js, not src/plugin.js.');
    const K = new Function(KNAP_SOURCE)();
    if (!K || !K.createEngine) throw new Error('Templater: the embedded Knap engine is not valid.');
    return K;
  }

  // ---- template page -> Knap source ---------------------------------------------------

  _children(items, rootGuid) {
    const kids = new Map();
    for (const it of items) {
      const k = it.parent_guid || rootGuid;
      if (!kids.has(k)) kids.set(k, []);
      kids.get(k).push(it);
    }
    return kids;
  }

  _templateSource(items, rootGuid) {
    const kids = this._children(items, rootGuid);
    const plain = (li) => (li.segments || []).map((s) => (typeof s.text === 'string' ? s.text : '')).join('');
    // The editor can still turn a line inside a code block into a heading, task, list item or
    // quote (typing "## " does it). Put the Markdown prefix back so the template keeps it.
    // "\- [ ]", "\## " etc. stop the editor from formatting the line; drop the backslash.
    const unescape = (s) => s.replace(/^([\t ]*)\\(?=[-*+#>]|\d+[.)])/, '$1');
    const line = (li) => {
      const s = unescape(plain(li)), pr = li.props || {};
      switch (li.type) {
        case 'heading': return '#'.repeat(pr.hsize || 1) + ' ' + s;
        case 'task': return (pr.done ? '- [x] ' : '- [ ] ') + s;
        case 'ulist': return '- ' + s;
        case 'olist': return '1. ' + s;
        case 'quote': return '> ' + s;
        default: return s;
      }
    };
    const flatten = (guid, depth, out) => {
      for (const li of kids.get(guid) || []) { out.push('  '.repeat(depth) + line(li)); flatten(li.guid, depth + 1, out); }
      return out;
    };
    for (const it of items) {
      if (it.type !== 'block') continue;
      const lines = flatten(it.guid, 0, []);
      if (!lines.length || !/^\s*\{#\s*template\b[\s\S]*#\}\s*$/i.test(lines[0])) continue;
      // Tabs or two spaces of indent = one level; encode as IND so Knap loops keep nesting.
      return this._join(lines.slice(1).map((l) => {
        const lead = l.match(/^[\t ]*/)[0];
        const depth = (lead.match(/\t/g) || []).length + Math.floor(lead.replace(/\t/g, '').length / 2);
        return IND.repeat(depth) + l.slice(lead.length);
      }));
    }
    return this._serialize(items, rootGuid);
  }

  _serialize(items, rootGuid) {
    const kids = this._children(items, rootGuid);
    const out = [];
    const walk = (parentGuid, depth) => {
      for (const it of kids.get(parentGuid) || []) {
        const first = out.length === 0 && depth === 0;
        if (it.type === 'block') {
          const lang = (it.props && (it.props.language || it.props.lang)) || '';
          const lines = (kids.get(it.guid) || []).map((c) => this._segText(c.segments));
          if (first && /^ya?ml$/i.test(lang)) out.push('---', ...lines, '---');
          else { const ind = IND.repeat(depth); out.push(ind + '```' + lang, ...lines, ind + '```'); }
          continue;
        }
        const ind = IND.repeat(depth), s = this._segText(it.segments);
        switch (it.type) {
          case 'heading': out.push(ind + '#'.repeat((it.props && it.props.hsize) || 1) + ' ' + s); break;
          case 'task': out.push(ind + ((it.props && it.props.done) ? '- [x] ' : '- [ ] ') + s); break;
          case 'ulist': out.push(ind + '- ' + s); break;
          case 'olist': out.push(ind + '1. ' + s); break;
          case 'quote': out.push(ind + '> ' + s); break;
          case 'ref': case 'transclusion': out.push(ind + '[[' + ((it.props && it.props.guid) || '') + ']]'); break;
          case 'query': out.push(ind + '?query ' + ((it.props && it.props.filter_expr) || '')); break;
          case 'text': out.push(ind + s); break;
          default: continue; // images, files, artifacts, tables: not supported in templates yet
        }
        walk(it.guid, depth + 1);
      }
    };
    walk(rootGuid, 0);
    return this._join(out);
  }

  _join(out) {
    // A line that holds only Knap tags/comments renders as nothing: glue it to the next line
    // so {% if %} / {% endif %} lines do not leave blank lines behind. A {% endfor %} line also
    // eats the newline before it, because Knap already puts a line break between iterations.
    let src = '';
    for (const line of out) {
      const bare = line.replace(INDS, '').trim();
      if (/^(\{%[\s\S]*?%\}|\{#[\s\S]*?#\}\s*)+$/.test(bare)) {
        if (/^\{%-?\s*endfor\b/.test(bare)) src = src.replace(/\n$/, '') + bare + '\n';
        else src += bare;
      } else src += line + '\n';
    }
    return src;
  }

  _segText(segs) {
    let s = '';
    const inTag = (x) => x.lastIndexOf('{{') > x.lastIndexOf('}}') || x.lastIndexOf('{%') > x.lastIndexOf('%}');
    for (const seg of segs || []) {
      const t = seg.text;
      switch (seg.type) {
        case 'text': case 'link': case 'hashtag': s += t; break;
        case 'bold': case 'italic': {
          // Inside a Knap tag this "formatting" is really underscores the editor swallowed.
          if (inTag(s)) {
            const m = seg.type === 'bold' ? '__' : '_';
            s += m + t;
            if (inTag(s)) s += m;
          } else s += (seg.type === 'bold' ? '**' : '*') + t + (seg.type === 'bold' ? '**' : '*');
          break;
        }
        case 'code': s += inTag(s) ? t : '`' + t + '`'; break;
        case 'linkobj': s += t && t.link ? `[${t.title || t.link}](${t.link})` : ''; break;
        case 'ref': s += t && t.guid ? `[[${t.guid}]]` : ''; break;
        case 'mention': { const u = this.data.getActiveUsers().find((x) => x.guid === t); s += u ? '@' + u.getDisplayName() : ''; break; }
        default: break;
      }
    }
    return s;
  }

  // ---- rendered body -> line items ----------------------------------------------------
  // One output line = one line item; each leading IND (or two spaces) = one nesting level.
  // (Thymer's own markdown import would fold a line that follows a task into that task.)

  async _writeBody(record, body) {
    const lastAt = [];               // lastAt[d] = last line item written at depth d
    const lines = body.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const lead = raw.match(INDS)[0];
      const depth = (lead.match(/⁣/g) || []).length + Math.floor(lead.replace(/⁣/g, '').length / 2);
      let d = Math.min(depth, lastAt.length);
      if (d && d === lastAt.length && lastAt[d - 1].type === 'query') d--; // query blocks cannot have children
      const parent = d ? lastAt[d - 1] : null, after = lastAt[d] || null;
      const line = raw.slice(lead.length).trim();
      let item, m;
      if ((m = /^```\s*([\w+-]*)\s*$/.exec(line))) {
        item = await record.createLineItem(parent, after, 'block', null, null);
        if (item && m[1]) { try { await item.setHighlightLanguage(m[1]); } catch (e) {} }
        let prev = null;
        while (++i < lines.length && !/^[\s⁣]*```\s*$/.test(lines[i])) {
          prev = await record.createLineItem(item, prev, 'text', [{ type: 'text', text: lines[i].replace(/⁣/g, '') }], null);
        }
      } else if ((m = /^\?query(?:\s+(.*))?$/.exec(line))) {
        // Thymer stores a query block's expression in the filter_expr meta property.
        item = await record.createLineItem(parent, after, 'query', null, m[1] ? { filter_expr: m[1].trim() } : null);
      } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
        item = await record.createLineItem(parent, after, 'heading', this._inline(m[2]), null);
        if (item) await item.setHeadingSize(m[1].length);
      } else if ((m = /^[-*]\s+\[([ xX])\]\s?(.*)$/.exec(line))) {
        item = await record.createLineItem(parent, after, 'task', this._inline(m[2]), null);
        if (item && m[1] !== ' ') { try { await item.setTaskStatus('done'); } catch (e) {} }
      } else if ((m = /^[-*+]\s?(.*)$/.exec(line)) && (line.length === 1 || /^[-*+]\s/.test(line))) {
        item = await record.createLineItem(parent, after, 'ulist', this._inline(m[1]), null);
      } else if ((m = /^\d+[.)](?:\s+(.*))?$/.exec(line))) {
        item = await record.createLineItem(parent, after, 'olist', this._inline(m[1] || ''), null);
      } else if ((m = /^>\s?(.*)$/.exec(line))) {
        item = await record.createLineItem(parent, after, 'quote', this._inline(m[1]), null);
      } else {
        item = await record.createLineItem(parent, after, 'text', line ? this._inline(line) : null, null);
      }
      if (!item) throw new Error('Templater: could not write line ' + (i + 1));
      lastAt[d] = item; lastAt.length = d + 1;
    }
  }

  _inline(text) {
    const segs = [];
    const re = /\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)(.+?)\*(?![\w*])|(?<!\w)_(?!\s)(.+?)_(?!\w)|`([^`]+)`|\[\[([0-9A-Z]{26})\]\]|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s)]+)|(?<![\w&])(#[\w-]+)/g;
    let last = 0, m;
    const push = (type, t) => { if (t !== '' && t != null) segs.push({ type, text: t }); };
    while ((m = re.exec(text))) {
      push('text', text.slice(last, m.index));
      if (m[1] != null || m[2] != null) push('bold', m[1] ?? m[2]);
      else if (m[3] != null || m[4] != null) push('italic', m[3] ?? m[4]);
      else if (m[5] != null) push('code', m[5]);
      else if (m[6] != null) segs.push({ type: 'ref', text: { guid: m[6] } });
      else if (m[7] != null) segs.push({ type: 'linkobj', text: { link: m[8], title: m[7] } });
      else if (m[9] != null) push('link', m[9]);
      else if (m[10] != null) push('hashtag', m[10]);
      last = re.lastIndex;
    }
    push('text', text.slice(last));
    return segs.length ? segs : null;
  }

  // ---- frontmatter -> title + properties ----------------------------------------------

  _splitFrontmatter(text) {
    const m = /^\s*---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
    if (!m) return { front: [], body: text };
    const front = [];
    for (const line of m[1].split('\n')) {
      const kv = /^\s*([^:#][^:]*?)\s*:\s*(.*)$/.exec(line);
      if (!kv) continue;
      const unq = (v) => v.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
      let v = kv[2].trim();
      v = /^\[.*\]$/.test(v) ? v.slice(1, -1).split(',').map(unq).filter(Boolean) : unq(v);
      front.push([kv[1], v]);
    }
    return { front, body: text.slice(m[0].length) };
  }

  _applyFront(record, col, front) {
    const warnings = [];
    const fields = ((col && col.getConfiguration().fields) || []);
    for (const [key, value] of front) {
      if (value === '' || (Array.isArray(value) && !value.length)) continue;
      const lk = key.toLowerCase();
      const field = fields.find((f) => f.id === key || (f.label || '').toLowerCase() === lk);
      const prop = record.prop(field ? field.label : key);
      if (!prop) { warnings.push(`Template: no property "${key}" in this collection.`); continue; }
      try {
        const type = field ? field.type : 'text';
        const vals = Array.isArray(value) ? value : [value];
        const many = !!(field && field.many);
        if (type === 'choice') {
          if (!prop.setChoice(many ? vals : vals[0])) warnings.push(`Template: "${vals.join(', ')}" is not a choice of ${key}.`);
        } else if (type === 'datetime') {
          const dts = vals.map((v) => this._toDateTime(v)).filter(Boolean);
          if (dts.length) prop.set(many ? dts.map((d) => d.value()) : dts[0].value());
          else warnings.push(`Template: cannot read "${vals[0]}" as a date for ${key}.`);
        } else if (type === 'number') {
          const n = vals.map(Number).filter((x) => !Number.isNaN(x));
          if (n.length) prop.set(many ? n : n[0]);
        } else {
          prop.set(many ? vals : vals.join(', '));
        }
      } catch (e) { warnings.push(`Template: could not set ${key} (${e.message}).`); }
    }
    return warnings;
  }

  _toDateTime(v) {
    v = String(v).trim();
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (m) return DateTime.dateOnly(+m[1], +m[2] - 1, +m[3]);
    m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(v);
    if (m) return DateTime.dateAndTime(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    // Numeric dates like 12/03/1990 are read in this plugin's date order (day first unless
    // configured), because Thymer's own parser reads them month first.
    m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(v);
    if (m) {
      let [d, mo] = this._dateOrder() === 'MDY' ? [+m[2], +m[1]] : [+m[1], +m[2]];
      if (mo > 12 && d <= 12) [d, mo] = [mo, d]; // only one reading makes sense
      let y = m[3] == null ? new Date().getFullYear() : +m[3];
      if (m[3] && m[3].length === 2) y += y <= new Date().getFullYear() % 100 ? 2000 : 1900;
      const ok = mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(y, mo, 0).getDate();
      return ok ? DateTime.dateOnly(y, mo - 1, d) : null;
    }
    return DateTime.parseDateTimeString(v); // "tomorrow", "next monday 9am", ...
  }

  // "DMY" or "MDY": custom.dateOrder, else the order the system locale writes dates in.
  _dateOrder() {
    if (this._order) return this._order;
    const want = String(this._dateOrderSetting || '').toUpperCase();
    if (want === 'DMY' || want === 'MDY') return (this._order = want);
    try {
      const parts = new Intl.DateTimeFormat().formatToParts(new Date(2001, 10, 22)).map((p) => p.type);
      return (this._order = parts.indexOf('month') < parts.indexOf('day') ? 'MDY' : 'DMY');
    } catch (e) { return (this._order = 'DMY'); }
  }

  // A DateTime as template text: YYYY-MM-DD, or YYYY-MM-DDTHH:mm with a time.
  _isoOf(dt) {
    const p = dt.getParts(), z = (n) => String(n).padStart(2, '0');
    if (p.year == null) return null;
    const date = `${p.year}-${z(p.month + 1)}-${z(p.day)}`;
    return p.hours == null ? date : `${date}T${z(p.hours)}:${z(p.minutes || 0)}`;
  }

  // ---- prompts ------------------------------------------------------------------------
  // {{ "Relationship" | prompt }} asks for a value while the template renders.
  // {{ "Mood" | prompt:"Good,Bad" }} offers those options. A label that names a property of
  // the collection picks the input from its type: a choice property lists its choices.
  // Each label is asked once per page, questions one at a time; Skip/Escape gives "".

  _asker(col) {
    const cache = new Map();
    let queue = Promise.resolve();
    const fields = (col && col.getConfiguration().fields) || [];
    return {
      asked: () => cache.size > 0,
      ask: (value, param, rawArgs) => {
        const label = String(value ?? '').trim();
        const key = label.toLowerCase();
        if (!cache.has(key)) {
          const q = this._question(label, param, rawArgs, fields);
          const p = queue.then(() => this._askUser(q)).then((a) => (a == null ? '' : String(a)));
          queue = p.catch(() => {});
          cache.set(key, p);
        }
        return cache.get(key);
      },
    };
  }

  _question(label, param, rawArgs, fields) {
    let arg = rawArgs && rawArgs.length ? rawArgs[0] : (param || '').trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
    let options = Array.isArray(arg) ? arg.map(String)
      : arg != null && String(arg).trim() ? String(arg).split(',').map((s) => s.trim()).filter(Boolean) : null;
    const field = fields.find((f) => (f.label || '').trim().toLowerCase() === label.toLowerCase() || f.id === label);
    const kind = field ? field.type : 'text';
    if (!options && kind === 'choice') options = (field.choices || []).filter((c) => c.active !== false).map((c) => c.label);
    return { label, options: options && options.length ? options : null, kind };
  }

  // A small modal: Thymer's plugin API has no text prompt. Resolves to the answer or null.
  _askUser({ label, options, kind }) {
    return new Promise((resolve) => {
      if (!this._css) { this._css = true; this.ui.injectCSS(PROMPT_CSS); }
      const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
      // Colours come from the theme's own variables (the command palette's), so it matches.
      const wrap = el('div', 'tpl-prompt'), box = el('div', 'tpl-prompt-box');
      const input = el('input', 'tpl-prompt-input');
      input.type = 'text';
      const example = this._dateOrder() === 'MDY' ? '03/12/1990' : '12/03/1990';
      input.placeholder = options ? 'Type to filter' : kind === 'datetime' ? `e.g. ${example}, 1990-03-12 or next friday` : '';
      if (kind === 'number') input.inputMode = 'decimal';
      box.append(el('div', 'tpl-prompt-label', label), input);

      // Dates: show what the typed text will be read as, and answer in YYYY-MM-DD form.
      let dateValue = null;
      if (kind === 'datetime' && !options) {
        const hint = el('div', 'tpl-prompt-hint');
        box.append(hint);
        input.addEventListener('input', () => {
          const t = input.value.trim();
          let dt = null;
          try { dt = t ? this._toDateTime(t) : null; } catch (e) {}
          dateValue = dt ? this._isoOf(dt) : null;
          let shownDate = '';
          if (dateValue) {
            const o = { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' };
            if (dateValue.includes('T')) Object.assign(o, { hour: '2-digit', minute: '2-digit' });
            shownDate = dt.toDate().toLocaleString(undefined, o);
          }
          hint.textContent = !t ? '' : dateValue ? shownDate : 'Not a date yet';
          hint.classList.toggle('is-bad', !!t && !dateValue);
        });
      }

      // Fit the part of the screen the on-screen keyboard leaves visible (Android, iOS).
      const vv = window.visualViewport;
      const fit = () => {
        if (!vv) return;
        Object.assign(wrap.style, { inset: 'auto', left: vv.offsetLeft + 'px', top: vv.offsetTop + 'px',
          width: vv.width + 'px', height: vv.height + 'px', paddingTop: Math.max(12, Math.round(vv.height * 0.12)) + 'px' });
      };
      if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }

      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true; wrap.remove(); this._prompts.delete(finish);
        if (vv) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); }
        resolve(v);
      };
      (this._prompts || (this._prompts = new Set())).add(finish);

      const items = (options || []).map((o) => { const b = el('div', 'tpl-prompt-option', o); b.setAttribute('role', 'option'); b.onclick = () => finish(o); return b; });
      let sel = 0;
      const shown = () => items.filter((b) => !b.classList.contains('is-hidden'));
      const mark = () => {
        const v = shown();
        items.forEach((b) => b.classList.remove('is-sel'));
        if (!v.length) return;
        sel = Math.max(0, Math.min(sel, v.length - 1));
        v[sel].classList.add('is-sel'); v[sel].scrollIntoView({ block: 'nearest' });
      };
      if (items.length) {
        const list = el('div', 'tpl-prompt-list'); list.setAttribute('role', 'listbox');
        list.style.minHeight = Math.min(items.length, 3) * 2.3 + 'em'; // never squeezed to nothing
        list.append(...items); box.append(list);
        input.addEventListener('input', () => {
          const q = input.value.trim().toLowerCase();
          items.forEach((b) => b.classList.toggle('is-hidden', !!q && !b.textContent.toLowerCase().includes(q)));
          sel = 0; mark();
        });
      }
      // With options, OK/Enter takes the highlighted one; typed text that matches none is used as is.
      const submit = () => {
        const v = shown(), t = input.value.trim();
        if (v.length) return finish(v[sel].textContent);
        if (kind === 'datetime' && !options && t) { if (dateValue) finish(dateValue); else input.focus(); return; }
        finish(t);
      };

      const btns = el('div', 'tpl-prompt-buttons');
      const skip = el('button', null, 'Skip'), ok = el('button', 'primary', 'OK');
      skip.type = ok.type = 'button'; skip.onclick = () => finish(null); ok.onclick = submit;
      btns.append(skip, ok); box.append(btns);

      wrap.addEventListener('keydown', (e) => {
        e.stopPropagation(); // keep Thymer's shortcuts out of the prompt
        if (e.key === 'Escape') { e.preventDefault(); finish(null); }
        else if (e.key === 'Enter' && (e.target === input || e.target === wrap)) { e.preventDefault(); submit(); }
        else if (items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); sel += e.key === 'ArrowDown' ? 1 : -1; mark(); }
      });
      wrap.append(box); fit(); document.body.append(wrap); mark();
      // On touch screens a list of choices is tapped: do not pop the keyboard up over it.
      const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (!(touch && items.length)) setTimeout(() => input.focus(), 0);
    });
  }

  // ---- misc ---------------------------------------------------------------------------

  _toast(message) { this.ui.addToaster({ title: 'Templater', message, dismissible: true, autoDestroyTime: 8000 }); }
  _fail(e) { console.error('[templater]', e); this._toast(e.message || String(e)); }
  _log(...a) { if (this._debug) console.log('[templater]', ...a); }
}
