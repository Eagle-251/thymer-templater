// Tests for dist/plugin.js against a small mock of the Thymer plugin API.
// Run with: npm test   (builds first)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ---- mock Thymer environment ------------------------------------------------------------

class FakeDateTime {
  constructor(parts) { this.parts = parts; }
  value() { return this.parts; }
  static dateOnly(y, m, d) { return new FakeDateTime({ y, m, d }); }
  static dateAndTime(y, m, d, h, min, s) { return new FakeDateTime({ y, m, d, h, min, s }); }
  static parseDateTimeString(s) { return s === 'next monday 9am' ? new FakeDateTime({ phrase: s }) : null; }
}
globalThis.window = globalThis;
globalThis.DateTime = FakeDateTime;

const code = readFileSync(new URL('../dist/plugin.js', import.meta.url), 'utf8');
const Plugin = new Function('AppPlugin', code + '\nreturn Plugin;')(class {});

function makePlugin() {
  const p = new Plugin();
  p._map = new Map(); p._done = new Set(); p._engine = null; // state normally set up by onLoad
  p.data ={ getActiveUsers: () => [{ guid: 'U1', getDisplayName: () => 'Ewan' }] };
  return p;
}

// A record that records the line items written to it.
function fakeRecord(guid = 'REC') {
  const items = [];
  let n = 0;
  return {
    guid, items,
    getName: () => 'Typed name',
    async createLineItem(parent, after, type, segments, props) {
      const it = { guid: 'L' + (++n), type, parent: parent ? parent.guid : null, after: after ? after.guid : null,
                   text: (segments || []).map((s) => (typeof s.text === 'string' ? s.text : `[ref ${s.text.guid}]`)).join(''),
                   segments, props, async setHeadingSize(h) { this.hsize = h; }, async setHighlightLanguage(l) { this.lang = l; },
                   async setTaskStatus(s) { this.status = s; } };
      items.push(it);
      return it;
    },
  };
}

// Line items as Thymer returns them for a template page.
function page() {
  const items = []; let n = 0;
  const add = (type, text, parent, props) => {
    const it = { guid: 'T' + (++n), type, parent_guid: parent ? parent.guid : null, props: props || null,
                 segments: text == null ? [] : Array.isArray(text) ? text : [{ type: 'text', text }] };
    items.push(it); return it;
  };
  return { items, add };
}

async function renderPage(p, items, variables) {
  const out = await p._render(p._templateSource(items, 'ROOT'), variables);
  const { front, body } = p._splitFrontmatter(out);
  const rec = fakeRecord(variables.guid);
  await p._writeBody(rec, body.replace(/^\n+|\s+$/g, ''));
  return { front, rec };
}

const VARS = { title: 'Apollo', date: '2026-12-11T12:30:00', today: '2026-12-11', time: '12:30', collection: 'Projects', user: 'Ewan', guid: 'NEWPAGE' };

// ---- tests ------------------------------------------------------------------------------

test('code-block template: frontmatter, loop nesting, live query', async () => {
  const p = makePlugin();
  const tpl = page();
  tpl.add('heading', 'How this template is used', null, { hsize: 2 });
  tpl.add('task', 'documentation task, not part of the template');
  const block = tpl.add('block', null);
  for (const l of [
    '{# template #}', '---',
    'title: {{ date | date:"YYYY-MM" }} {{ title ?? "New project" }}',
    'Due: {{ date | date_modify:"+6 weeks" | date:"YYYY-MM-DD" }}',
    'Tags: [project, "b c"]', '---',
    '# {{ title }}',
    '{% for step in "Scope,People" | split:"," %}',
    '- [ ] {{ step }}',
    '  - [ ] Notes for {{ step | lower }}',
    '{% endfor %}',
    '?query @todo @rguid="{{ guid }}"',
    '  indented after a query',
    '1. ',
  ]) tpl.add('text', l, block);

  const { front, rec } = await renderPage(p, tpl.items, VARS);
  assert.deepEqual(front, [['title', '2026-12 Apollo'], ['Due', '2027-01-22'], ['Tags', ['project', 'b c']]]);
  const rows = rec.items.map((i) => [i.type, i.text, i.parent]);
  assert.deepEqual(rows, [
    ['heading', 'Apollo', null],
    ['task', 'Scope', null],
    ['task', 'Notes for scope', 'L2'],
    ['task', 'People', null],
    ['task', 'Notes for people', 'L4'],
    ['query', '', null],
    ['text', 'indented after a query', null],   // a query block cannot have children
    ['olist', '', null],
  ]);
  assert.deepEqual(rec.items[5].props, { filter_expr: '@todo @rguid="NEWPAGE"' });
  assert.ok(!rec.items.some((i) => i.text.includes('documentation')), 'text outside the block is ignored');
});

test('code-block template: lines the editor turned into headings or tasks keep their prefix', async () => {
  const p = makePlugin();
  const tpl = page();
  const block = tpl.add('block', null);
  tpl.add('text', '{# template #}', block);
  tpl.add('heading', 'Meetings', block, { hsize: 2 });
  const task = tpl.add('task', 'Say hello to {{ title }}', block);
  tpl.add('ulist', 'nested', task);
  const { rec } = await renderPage(p, tpl.items, VARS);
  assert.deepEqual(rec.items.map((i) => [i.type, i.text, i.parent, i.hsize]), [
    ['heading', 'Meetings', null, 2],
    ['task', 'Say hello to Apollo', null, undefined],
    ['ulist', 'nested', 'L2', undefined],
  ]);
});

test('code-block template: a leading backslash escapes Markdown markers', async () => {
  const p = makePlugin();
  const tpl = page();
  const block = tpl.add('block', null);
  for (const l of ['{# template #}', '\\## Meetings', '\\- [ ] Call {{ title }}', '  \\- [ ] nested', '\\1. first', '\\> quote', 'a \\- b'])
    tpl.add('text', l, block);
  const { rec } = await renderPage(p, tpl.items, VARS);
  assert.deepEqual(rec.items.map((i) => [i.type, i.text, i.parent, i.hsize]), [
    ['heading', 'Meetings', null, 2],
    ['task', 'Call Apollo', null, undefined],
    ['task', 'nested', 'L2', undefined],
    ['olist', 'first', null, undefined],
    ['quote', 'quote', null, undefined],
    ['text', 'a \\- b', null, undefined],
  ]);
});

test('prompt filter: asks once per label, in order, with options from the property or the template', async () => {
  const p = makePlugin();
  const col = { getConfiguration: () => ({ fields: [
    { id: 'rel', label: 'Relationship', type: 'choice', choices: [
      { id: 'f', label: 'Friend' }, { id: 'w', label: 'Work' }, { id: 'x', label: 'Old', active: false }] },
    { id: 'bd', label: 'Birthday', type: 'datetime' },
  ] }) };
  const questions = [];
  const answers = { Relationship: 'Work', Birthday: 'next monday 9am', Mood: null, 'Where did you meet?': 'At *work*' };
  p._askUser = async (q) => { questions.push(q); await new Promise((r) => setTimeout(r, 1)); return answers[q.label]; };
  const src = [
    '---',
    'Relationship: {{ "Relationship" | prompt }}',
    'Birthday: {{ "Birthday" | prompt }}',
    '---',
    'Met: {{ "Where did you meet?" | prompt }}',
    'Mood: {{ "Mood" | prompt:"Good,Bad" }}.',
    '{% set rel = "relationship" | prompt %}{% if rel == "Work" %}Colleague{% endif %}',
    '',
  ].join('\n');
  const out = await p._render(src, VARS, p._asker(col));
  assert.deepEqual(questions, [
    { label: 'Relationship', options: ['Friend', 'Work'], kind: 'choice' },
    { label: 'Birthday', options: null, kind: 'datetime' },
    { label: 'Where did you meet?', options: null, kind: 'text' },
    { label: 'Mood', options: ['Good', 'Bad'], kind: 'text' },
  ]);
  assert.equal(out, '---\nRelationship: Work\nBirthday: next monday 9am\n---\nMet: At *work*\nMood: .\nColleague\n');
});

test('prompt filter without an asker renders empty', async () => {
  const p = makePlugin();
  assert.equal(await p._render('a{{ "X" | prompt }}b', VARS), 'ab');
});

test('whole-page template: yaml frontmatter, structure, underscore repair, query copy', async () => {
  const p = makePlugin();
  const tpl = page();
  const y = tpl.add('block', null, null, { language: 'yaml' });
  tpl.add('text', 'title: {{ today }}', y);
  const h = tpl.add('heading', 'Log', null, { hsize: 1 });
  // The editor turned date_modify's underscore into italics:
  tpl.add('text', [{ type: 'text', text: 'Yesterday {{ date | date' }, { type: 'italic', text: 'modify:"-1 day" | date:"dddd" }}' }], h);
  tpl.add('text', [{ type: 'bold', text: 'Bold' }, { type: 'text', text: ' outside a tag' }], h);
  tpl.add('query', null, h, { filter_expr: '@due <= @today' });

  const { front, rec } = await renderPage(p, tpl.items, VARS);
  assert.deepEqual(front, [['title', '2026-12-11']]);
  assert.deepEqual(rec.items.map((i) => [i.type, i.text, i.parent]), [
    ['heading', 'Log', null],
    ['text', 'Yesterday Thursday', 'L1'],
    ['text', 'Bold outside a tag', 'L1'],
    ['query', '', 'L1'],
  ]);
  assert.equal(rec.items[2].segments[0].type, 'bold');
  assert.deepEqual(rec.items[3].props, { filter_expr: '@due <= @today' });
});

test('conditionals leave no blank lines; template errors name the line', async () => {
  const p = makePlugin();
  const src = p._join(['A', '{% if false %}', 'hidden', '{% endif %}', 'B', '{# comment #}', 'C']);
  assert.equal(await p._render(src, VARS), 'A\nB\nC\n');
  await assert.rejects(p._render('ok\n{{ x | nosuchfilter }}', VARS), /line 2: Unknown filter "nosuchfilter"/);
});

test('properties: choice, date, natural-language date, number, multi-value, unknown', () => {
  const p = makePlugin();
  const set = {};
  const prop = (label) => ['Status', 'Start', 'Review', 'Quarter', 'Tags'].includes(label) ? {
    set: (v) => { set[label] = v; },
    setChoice: (v) => { set[label] = v; return v !== 'Nope'; },
  } : null;
  const col = { getConfiguration: () => ({ fields: [
    { id: 'status', label: 'Status', type: 'choice' }, { id: 'start', label: 'Start', type: 'datetime' },
    { id: 'review', label: 'Review', type: 'datetime' }, { id: 'quarter', label: 'Quarter', type: 'number' },
    { id: 'tags', label: 'Tags', type: 'text', many: true }] }) };
  const warnings = p._applyFront({ prop }, col, [
    ['status', 'Active'], ['Start', '2026-12-11'], ['Review', 'next monday 9am'], ['Quarter', '4'],
    ['Tags', ['a', 'b']], ['Missing', 'x'], ['Status', 'Nope'],
  ]);
  assert.deepEqual(set, { Status: 'Nope', Start: { y: 2026, m: 11, d: 11 }, Review: { phrase: 'next monday 9am' }, Quarter: 4, Tags: ['a', 'b'] });
  assert.deepEqual(warnings, ['Template: no property "Missing" in this collection.', 'Template: "Nope" is not a choice of Status.']);
});

test('numeric dates follow the date order, not Thymer\'s month-first parser', () => {
  const p = makePlugin();
  const v = (s) => { const d = p._toDateTime(s); return d && d.value(); };
  p._dateOrderSetting = 'DMY';
  assert.deepEqual(v('12/03/1990'), { y: 1990, m: 2, d: 12 });
  assert.deepEqual(v('12-03-1990'), { y: 1990, m: 2, d: 12 });
  assert.deepEqual(v('3.12.90'), { y: 1990, m: 11, d: 3 });
  assert.deepEqual(v('1/2/05'), { y: 2005, m: 1, d: 1 });
  assert.deepEqual(v('03/25/2025'), { y: 2025, m: 2, d: 25 }, 'only one reading makes sense');
  assert.equal(v('31/02/2025'), null);
  assert.deepEqual(v('1990-03-12'), { y: 1990, m: 2, d: 12 });
  p._order = null; p._dateOrderSetting = 'MDY';
  assert.deepEqual(v('12/03/1990'), { y: 1990, m: 11, d: 3 });
  assert.equal(p._isoOf({ getParts: () => ({ year: 1990, month: 2, day: 12 }) }), '1990-03-12');
  assert.equal(p._isoOf({ getParts: () => ({ year: 2026, month: 0, day: 5, hours: 9, minutes: 5 }) }), '2026-01-05T09:05');
});

test('only local, first-time record.created events apply a template', () => {
  const p = makePlugin();
  const applied = [];
  p._apply = async (r) => { applied.push(r.guid); };
  p._map.set('COL', 'TPL');
  const ev = (isLocal, recordGuid = 'R1') => ({ source: { isLocal }, collectionGuid: 'COL', recordGuid, getRecord: () => ({ guid: recordGuid }) });
  p._onCreated(ev(false));          // another client's page
  p._onCreated(ev(true));
  p._onCreated(ev(true));           // duplicate event for the same page
  p._onCreated({ ...ev(true, 'R2'), collectionGuid: 'OTHER' });
  assert.deepEqual(applied, ['R1']);
});

test('onUnload is safe without onLoad, and cleans up after it', () => {
  new Plugin().onUnload();                     // what Thymer's install dialog does

  const offs = [], removed = [];
  const p = new Plugin();
  p.getConfiguration = () => ({ custom: {} });
  p.ui = { addCommandPaletteCommand: () => ({ remove: () => removed.push(1) }) };
  let n = 0;
  p.events = { on: () => 'ev' + (++n), off: (id) => offs.push(id) };
  globalThis.requestIdleCallback = () => 7;
  globalThis.cancelIdleCallback = () => {};
  p.onLoad();
  p.onUnload();
  p.onUnload();                                // twice is fine too
  assert.deepEqual(offs, ['ev1']);             // the 'reload' listener
  assert.equal(removed.length, 2);             // both commands
  delete globalThis.requestIdleCallback; delete globalThis.cancelIdleCallback;
});

test('pages that already have content are left alone', async () => {
  const p = makePlugin();
  let wrote = false;
  p.data.getRecord = () => ({ getLineItems: async () => [] });
  p._writeBody = async () => { wrote = true; };
  const busy = { guid: 'X', getLineItems: async () => [{ segments: [{ type: 'text', text: 'hi' }] }] };
  await p._apply(busy, 'COL', 'TPL', true);
  assert.equal(wrote, false);
});
