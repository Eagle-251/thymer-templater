# Templater for Thymer

Collection templates for [Thymer](https://thymer.com), in the spirit of Obsidian's Templater. When you create a page in a collection, its template fills in the title, properties, content and live queries. Templates are written in [Knap](https://knap.md), the Markdown template language Obsidian uses.

Every collection can have its own template. A template is an ordinary page in a **Templates** collection, so you can document a template right next to it.

## Install

You need workspace admin rights.

**From a URL.** Publish this repository (for example on GitHub). Then in Thymer choose **Plugins → Add plugin → Install from URL** and paste the repository URL. Thymer reads `thymer-plugin.json`, which points at `plugin.json` and `dist/plugin.js`.

**By hand.** Create a global plugin. Paste `dist/plugin.js` under **Custom Code** and `plugin.json` under **Configuration**, then choose **Preview → Save**.

Then run **Templater: set up the templates collection** from the command palette. It creates a **Templates** collection with a **For collection** property, or adds that property to an existing collection with that name.

## Write a template

1. Add a page to **Templates**.
2. Set **For collection** to the name of the collection the template is for.
3. Put the template in a code block whose first line is `{# template #}`. Everything else on the page is ignored, so you can write notes about the template around the block.

```
{# template #}
---
title: {{ date | date:"YYYY-MM-DD" }} – {{ title ?? "Meeting" }}
Date: {{ date }}
Status: Planned
Week: {{ date | date:"GGGG-[W]WW" }}
Tags: [meeting, {{ date | date:"MMMM" | lower }}]
---
\## Agenda

\## Open actions from earlier meetings
?query @todo @"{{ collection }}" and not @rguid="{{ guid }}"

\## Actions
\- [ ] Follow up by {{ date | date_modify:"+7 days" | date:"ddd D MMM" }}
{% set dow = date | date:"d" %}
{% if dow == "5" %}
\> It's Friday – write the weekly review.
{% endif %}
```

What the parts do:

- **Frontmatter** (between the `---` lines) is optional:
    - `title:` sets the page title.
    - Every other `Key: value` line sets the property with that name.
    - Choices take the choice's label. Dates take `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm`, a numeric date like `12/03/1990` (day first unless `dateOrder` says otherwise), or a Thymer phrase like `next monday 9am`. Numbers work as you'd expect. Multi-value properties take `[a, b]`.
- **The body** is Markdown: headings, `- [ ]` tasks, `-` and `1.` lists, `>` quotes, code blocks, `**bold**`, `*italic*`, `` `code` ``, links, `#tags` and `\[[guid]]` references. Indent with two spaces or a tab to nest a line under the one above.
- **`?query <expression>`** becomes a live query block. Variables are filled in first, so a query can refer to the new page through `{{ guid }}`.
- **Knap** supplies the logic: filters, `{% if %}`, `{% for %}`, `{% set %}`, `{# comments #}` and `??` fallbacks. See [knap.md](https://knap.md) for the full syntax. A line that holds only a tag or comment leaves no blank line behind.

### Variables

| Variable | Value |
| --- | --- |
| `title` | The name the page was created with (empty if none) |
| `date`, `now` | Local date and time, `YYYY-MM-DDTHH:mm:ss` |
| `today`, `time` | `YYYY-MM-DD` and `HH:mm` |
| `collection` | The collection's name |
| `user` | Your display name (empty in multi-user workspaces) |
| `guid` | The new page's guid, for queries and references |

### Asking questions

The `prompt` filter asks for a value when the template is applied, in a pop-up:

```
{# template #}
---
Relationship: {{ "Relationship" | prompt }}
Birthday: {{ "Birthday" | prompt }}
---
\## How we met
{{ "Where did you meet?" | prompt }}
{% set mood = "Mood" | prompt:"Good,Bad" %}
{% if mood == "Bad" %}
\- [ ] Check in next week
{% endif %}
```

- The text before `| prompt` is the question. If it is the name of one of the collection's properties, the pop-up suits that property: a choice property lists its choices, and a date property takes `12/03/1990`, `1990-03-12` or a phrase like `next friday`, and shows the date it has understood as you type. The answer is the date as `YYYY-MM-DD`, so in the body you can format it: `{{ "Birthday" | prompt | date:"D MMMM YYYY" }}`.
- `prompt:"a,b,c"` offers your own options. You can type to filter them, or type something else.
- Each question is asked once per page, so you can reuse the answer: `{{ "Mood" | prompt }}` a second time gives the same answer without asking again. Questions come one at a time, in the order they appear.
- **Skip** or Escape leaves the value empty, and an empty property is left unset.
- If you type into the new page while a question is open, the template is not applied, so nothing you wrote is overwritten.

### Why a code block?

Thymer collects every task in the workspace, and no setting or plugin API can exclude a collection from that. Lines inside a code block are plain text, so the tasks in a template stay out of your task lists. The editor doesn't format text inside code blocks, so filter names like `date_modify` keep their underscores.

One exception: typing `- [ ] `, `## ` and similar at the start of a line still turns it into a real task or heading, even inside a code block. Start the line with a backslash instead (`\- [ ]`, `\## `, `\- `, `\1. `, `\> `), as in the example above. The editor leaves it as text and the plugin drops the backslash. A line the editor has already converted still works, but a converted task is tracked.

A template page **without** a `{# template #}` block still works: the whole page is the template, and an optional leading ```` ```yaml ```` block is the frontmatter. Its tasks will be tracked, though. Where the editor has turned an underscore into italics, filter names still work without it (`datemodify` is the same as `date_modify`).

## Behaviour

- **When templates apply:** only on the device that created the page. Pages created on other devices, duplicated pages and pages that already have content are left alone.
- **Existing pages:** **Templater: apply collection template to this page** applies the template to the open page.
- **Errors:** template errors and unknown properties appear as a toast that names the problem, and the line where there is one.
- **Mobile:** templates apply on Thymer's Android app too. Plugin commands may not be reachable there, so run setup on desktop.

## Configuration (`plugin.json` → `custom`)

| Key | Default | Meaning |
| --- | --- | --- |
| `templatesCollection` | `"Templates"` | Name or guid of the collection that holds templates |
| `debug` | `false` | Log indexing and timing to the console as `[templater]` |
| `dateOrder` | `""` | How to read numeric dates like `12/03/1990`: `"DMY"` (day first) or `"MDY"` (month first). Empty follows the system locale. |

## Performance

The plugin does almost nothing until it's needed:

- **At startup:** it only builds the template index, when the app is idle. That's one collection lookup and a read of the Templates pages.
- **Listeners:** it listens only to templated collections and the Templates collection itself. There's no polling.
- **Knap:** the engine is embedded in `dist/plugin.js` as text and compiled the first time a template is rendered (about 20 ms on desktop).

## Develop

```sh
npm install
npm test        # builds dist/plugin.js, then runs the tests against it
npm run build   # build only
```

`src/plugin.js` is the source. `build.mjs` bundles Knap and dayjs with esbuild and embeds them in `dist/plugin.js`. Commit `dist/plugin.js`, because Thymer installs the built file and doesn't build anything itself. The tests in `test/` run the built plugin against a mock of the Thymer API.

When you release, bump `version` in `thymer-plugin.json` and `package.json` and add an entry to `CHANGELOG.md`.

## Licence

`dist/plugin.js` includes Knap and dayjs, both MIT-licensed; see `THIRD_PARTY_NOTICES.md`.
