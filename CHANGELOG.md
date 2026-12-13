# Changelog

## 1.0.3

- In code-block templates, a backslash before a Markdown marker (`\- [ ]`, `\## `, `\- `, `\1. `, `\> `) stops Thymer's editor from turning the line into a real task or heading. The plugin drops the backslash, so template tasks stay out of your task lists.

## 1.0.2

- Fix headings losing their `## ` in code-block templates. Thymer's editor can turn a line in a code block into a heading, task, list item or quote. The plugin now puts the Markdown prefix back, keeping the heading size and nesting.

## 1.0.1

- Fix "this._subs is not iterable" in Thymer's install dialog, which unloads the plugin without loading it first. `onUnload` is now safe in any state.

## 1.0.0

First release, built from the TPL Test prototype.

- Per-collection templates, applied when a page is created on this device.
- Code-block templates (`{# template #}`), so template tasks aren't tracked, plus a whole-page fallback.
- Frontmatter sets the title and properties: choice, date, natural-language date, number, text and multi-value.
- Markdown body written as Thymer line items with the same structure as the template, including nesting inside loops.
- `?query` lines become live query blocks.
- Knap embedded in the build and compiled on first use, so there's no separate engine file to upload.
- Commands: apply the template to the open page; set up the templates collection.
