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
    const output = await this._render(source, this._variables(record, col));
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

  async _render(source, variables) {
    if (!this._engine) {
      const K = this._loadKnap();
      const f = K.standardFilters;
      // Underscore-free aliases: Thymer's editor can turn _x_ into italics while you type.
      const alias = {};
      for (const k of Object.keys(f)) if (k.includes('_')) alias[k.replace(/_/g, '')] = f[k];
      this._engine = K.createEngine({ filters: { ...f, ...alias } });
    }
    const res = await this._engine.render(source, { variables });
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
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (m) return DateTime.dateOnly(+m[1], +m[2] - 1, +m[3]);
    m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(v);
    if (m) return DateTime.dateAndTime(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    return DateTime.parseDateTimeString(v); // "tomorrow", "next monday 9am", ...
  }

  // ---- misc ---------------------------------------------------------------------------

  _toast(message) { this.ui.addToaster({ title: 'Templater', message, dismissible: true, autoDestroyTime: 8000 }); }
  _fail(e) { console.error('[templater]', e); this._toast(e.message || String(e)); }
  _log(...a) { if (this._debug) console.log('[templater]', ...a); }
}
