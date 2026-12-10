// Safe write-up rendering. The text is untrusted. No raw HTML is kept.

function esc(value) {
  return String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}

function inline(text) {
  let html = esc(text);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');
  html = html.replace(/(^|[\s(])(https:\/\/[^\s<)]+)/g, '$1<a href="$2" rel="noopener noreferrer">$2</a>');
  return html;
}

export function renderMarkdown(text) {
  const source = String(text || "").replace(/\r\n/g, "\n");
  if (!source.trim()) return "";
  const chunks = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let last = 0;
  let match;
  while ((match = re.exec(source))) {
    chunks.push({ kind: "text", value: source.slice(last, match.index) });
    chunks.push({ kind: "code", value: match[1] });
    last = match.index + match[0].length;
  }
  chunks.push({ kind: "text", value: source.slice(last) });
  return chunks.map((chunk) => {
    if (chunk.kind === "code") return "<pre><code>" + esc(chunk.value.replace(/\n$/, "")) + "</code></pre>";
    return blocks(chunk.value);
  }).join("");
}

function blocks(source) {
  const lines = source.split("\n");
  const out = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (!para.length) return;
    out.push("<p>" + inline(para.join(" ")) + "</p>");
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    out.push("<" + list.tag + ">" + list.items.map((item) => "<li>" + inline(item) + "</li>").join("") + "</" + list.tag + ">");
    list = null;
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flushPara();
      flushList();
      const level = heading[1].length === 1 ? "h2" : "h3";
      out.push("<" + level + ">" + inline(heading[2]) + "</" + level + ">");
      continue;
    }
    const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
    const numbered = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (bullet || numbered) {
      flushPara();
      const tag = bullet ? "ul" : "ol";
      if (!list || list.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list.items.push((bullet || numbered)[1]);
      continue;
    }
    flushList();
    para.push(trimmed);
  }
  flushPara();
  flushList();
  return out.join("");
}

export function httpsLinks(text) {
  const found = new Set();
  const re = /https:\/\/[^\s<>"')\]]+/g;
  let match;
  const source = String(text || "");
  while ((match = re.exec(source))) {
    found.add(match[0].replace(/[.,;:]+$/, ""));
  }
  return [...found].slice(0, 40);
}
