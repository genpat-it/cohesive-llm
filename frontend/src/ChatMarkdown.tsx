import React, {memo, useState, type ReactNode} from 'react';
import {Check, Copy} from 'lucide-react';
import {marked, type MarkedToken, type Token, type Tokens} from 'marked';

function CodeBlock({text, lang}: Tokens.Code) {
  const [last, setLast] = useState<{body:string;status:string}>();
  const status = last?.body === text ? last.status : 'Copy';
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setLast({body:text, status:'Copied'});
    } catch {
      setLast({body:text, status:'Select text to copy'});
    }
  }
  return <div className="reply-code">
    <div><span>{lang?.split(/\s/)[0] || 'Plain text'}</span>
      <button type="button" aria-live="polite" onClick={copy} onBlur={() => setLast(undefined)}>
        {status === 'Copied' ? <Check size={13}/> : <Copy size={13}/>}{status}
      </button>
    </div>
    <pre tabIndex={0}><code>{text}</code></pre>
  </div>;
}

function externalLink(href: string) {
  if (!/^https?:\/\//i.test(href) || /[\s\\]/.test(href)) return;
  try {
    const url = new URL(href);
    if (!url.username && !url.password) return url.href;
  } catch { /* Leave invalid destinations as text. */ }
}

function cells(row: Tokens.TableCell[], Tag: 'th' | 'td') {
  return row.map((cell, i) => <Tag key={i} style={{textAlign: cell.align ?? 'left'}}>
    {render(cell.tokens)}
  </Tag>);
}

// Render only the supported token types. Never insert model HTML or fetch embedded images.
function render(tokens: Token[]): ReactNode {
  return tokens.map((token, i) => {
    const t = token as MarkedToken;
    const key = t.type + i;
    switch (t.type) {
      case 'def': case 'space': return null;
      case 'br': return <br key={key}/>;
      case 'hr': return <hr key={key}/>;
      case 'text': return t.tokens ? render(t.tokens) : t.text;
      case 'escape': return t.text;
      case 'paragraph': return <p key={key}>{render(t.tokens)}</p>;
      case 'heading': {
        const Heading = t.depth === 1 ? 'h3' : t.depth === 2 ? 'h4' : 'h5';
        return <Heading key={key}>{render(t.tokens)}</Heading>;
      }
      case 'strong': return <strong key={key}>{render(t.tokens)}</strong>;
      case 'em': return <em key={key}>{render(t.tokens)}</em>;
      case 'del': return <del key={key}>{render(t.tokens)}</del>;
      case 'codespan': return <code key={key}>{t.text}</code>;
      case 'code': return <CodeBlock key={key} {...t}/>;
      case 'blockquote': return <blockquote key={key}>{render(t.tokens)}</blockquote>;
      case 'list': return t.ordered
        ? <ol key={key} start={t.start === '' ? undefined : t.start}>{render(t.items)}</ol>
        : <ul key={key}>{render(t.items)}</ul>;
      case 'list_item': return <li key={key}>{render(t.tokens)}</li>;
      case 'checkbox': return t.checked ? '☑ ' : '☐ ';
      case 'table': return <div className="reply-table" key={key} tabIndex={0}>
        <table><thead><tr>{cells(t.header, 'th')}</tr></thead>
          <tbody>{t.rows.map((row, j) => <tr key={j}>{cells(row, 'td')}</tr>)}</tbody>
        </table>
      </div>;
      case 'link': {
        const href = externalLink(t.href);
        return href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer">{render(t.tokens)}</a> : t.raw;
      }
      case 'image': return t.text;
      default: return token.raw;
    }
  });
}

export default memo(function ChatMarkdown({text, streaming}: {text: string; streaming?: boolean}) {
  let content: ReactNode;
  try {
    content = render(marked.lexer(text, {gfm: true, breaks: true}));
  } catch {
    content = <span style={{whiteSpace: 'pre-wrap'}}>{text}</span>;
  }
  return <div className="message-text chat-markdown">{content}{streaming && <span className="cursor"/>}</div>;
});
