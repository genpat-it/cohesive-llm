import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ChatMarkdown from '../src/ChatMarkdown.tsx';

const reply = (text: string, streaming = false) => renderToStaticMarkup(createElement(ChatMarkdown, {text, streaming}));

test('headings, emphasis, nested lists, line breaks and literal scientific expressions', () => {
  const html = reply('## **Rain gauges**\n\n* *North*\n  * 2 * 3\n* South\n\n1. Read *.tsv and *.csv\n2. Check `**/*.gz`\nKeep \\* literal');
  for (const fragment of ['<h4><strong>Rain gauges</strong></h4>', '<ul><li><em>North</em><ul><li>2 * 3</li>', 'Read *.tsv and *.csv','<code>**/*.gz</code>', '<br/>Keep * literal']) assert.ok(html.includes(fragment), html);
});

test('streamed partial fence and final code retain whitespace and escape markup', () => {
  const body = '```nextflow\nif (x < 5) {\n  println "**"\n}';
  for (const streaming of [true, false]) {
    const html = reply(streaming ? body : body+'\n```', streaming);
    assert.ok(html.includes('if (x &lt; 5) {\n  println &quot;**&quot;\n}'));
    assert.equal(html.includes('class="cursor"'), streaming);
    assert.match(html, /<button[^>]*>.*Copy<\/button>/);
  }
});

test('renders a scrollable accessible table with column headers', () => {
  const html = reply('| Site | mm |\n|---|---:|\n| **North** | 7 |');
  assert.match(html, /reply-table.*<th style="text-align:left">Site<\/th>/);
  assert.match(html, /<td style="text-align:right">7<\/td>/);
});

test('no active HTML, automatic image loads or unsafe links from assistant content', () => {
  const html = reply('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[bad](javascript:alert%281%29) ![photo](https://example.org/pixel) [auth](https://name:secret@example.com) [ok](https://example.org/a) [source](src/main.nf)');
  assert.doesNotMatch(html, /<script|<img|href="javascript:|href="https:\/\/name:/);
  assert.equal(html.match(/<a /g)?.length, 1);
  assert.match(html,/href="https:\/\/example.org\/a" target="_blank" rel="noopener noreferrer"/);
  assert.match(html,/src\/main.nf/);
});
