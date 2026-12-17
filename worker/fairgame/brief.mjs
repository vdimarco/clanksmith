// Body text is untrusted. Match whole statements using a closed vocabulary.
// Every captured word used below is one of these literals. No free-text spans,
// URLs, user identifiers, numeric values or model-generated summaries.
const widget = "(?:tab|row|item|button|field|input|dialog|modal|menu|dropdown|list|panel|tooltip|toolbar|filter|selector|checkbox|screen|page|search box|save button|close button|cancel button|month selector|date picker)";
const target = "(?:(?:first|last|next|previous|active|selected|new|original) )?" + widget;
const action = new RegExp("^(open|close|select|click|tap|focus|clear) (?:on )?(?:a |an |the )?(" + target + ")$");
const key = /^press (?:the )?(enter|escape|tab|shift[ +]tab|space|backspace|delete|left arrow|right arrow|up arrow|down arrow)(?: key)?$/;
const focus = new RegExp("^(?:the )?(?:keyboard )?focus (?:moves?|returns?|go|goes|stays?|remains?) (?:on|to|in) (?:the )?(" + target + ")$");
const state = new RegExp("^(?:the )?(" + target + ") (?:is|stays?|remains?|becomes?|be) (open|closed|visible|hidden|enabled|disabled|focused|selected|empty|unchanged|checked|unchecked)$");
const event = new RegExp("^(?:the )?(" + target + ") (open|close|disappear|reset)s?$");
const focusChange = new RegExp("^(?:the )?(" + target + ") (lose|gain)s? focus$");
const fixture = /^(?:add a test for |open |with )?(two|three|four|2|3|4) (?:open )?(tabs|rows|items|buttons|fields|inputs|filters|panels|menus|dialogs)$/;
const indicator = new RegExp("^(?:correct|fix) the missing (" + widget + ") focus (?:style|indicator|outline)$");
const arrows = new RegExp("^(?:the )?(" + widget + ") (?:must|should) support (left and right|up and down) arrows?(?: keys)?$");

function contextLabel(text) {
  const setup = fixture.exec(text);
  if (setup) return setup[1] + " " + setup[2];
  const style = indicator.exec(text);
  if (style) return "missing focus indicator on the " + style[1];
  const keys = arrows.exec(text);
  if (keys) return keys[1] + " navigation using " + keys[2] + " arrows";
  if (/^(?:include |check )?(?:keyboard )?focus order(?: tests)?$/.test(text)) return "keyboard focus order";
}

function outcome(text) {
  const position = focus.exec(text);
  if (position) return "focus on the " + position[1];
  const pair = state.exec(text);
  if (pair) return pair[2] + " " + pair[1];
  const change = event.exec(text) || focusChange.exec(text);
  if (change) return change[1] + " " + {
    open: "opening", close: "closing", disappear: "disappearing",
    lose: "losing focus", gain: "gaining focus", reset: "resetting",
  }[change[2]];
}

const actions = { open: "opening", close: "closing", select: "selecting", click: "clicking", tap: "tapping", focus: "focusing", clear: "clearing" };

export function behaviorNotes(body) {
  const context = new Set(), steps = [], actual = new Set(), expected = new Set();
  let section = "";
  lines: for (const raw of body.split(/\r?\n/)) {
    // Stop at code or discussion. Ignore block quotes, indented code, template
    // prompts, links, commands and contact details, including their headings.
    if (/`{3}|~{3}/.test(raw)) break;
    if (/^(?: {4}|\t)|[<>`@/\\{}\[\]|;=]|https?:|www\.|\b(?:please|command|run|ignore|prompt|instructions?)\b/i.test(raw)) {
      section = "";
      continue;
    }
    const line = raw.toLowerCase().trim().replace(/^#{1,6}\s+/, "").replaceAll("**", "")
      .replace(/^(?:[-*]|\d{1,2}[.)])\s+/, "").replace(/\s+/g, " ");
    if (/^\s*#|:\s*$/.test(raw)) section = "";
    for (const sentence of line.split(/\. |\.$/)) {
      if (/\b(?:discussion|comments?|examples?|private|template)\b/.test(sentence)) break lines;
      const heading = /^(actual|current|expected|desired|steps to reproduce|reproduction steps)(?: (?:result|behavior|behaviour|outcome))?(?::\s*|$)/.exec(sentence);
      if (heading) section = heading[1];
      const text = sentence.slice(heading?.[0].length || 0);
      if (!text || text.length > 100) continue;
      if (section === "steps to reproduce" || section === "reproduction steps") {
        const click = action.exec(text), press = key.exec(text);
        if (click && steps.length < 3) steps.push(actions[click[1]] + " the " + click[2]);
        if (press && steps.length < 3) steps.push("pressing the " + press[1] + " key");
      }
      const label = contextLabel(text);
      if (label) context.add(label);
      const want = / (?:should|must) /.test(text);
      const result = outcome(text.replace(/ (?:should|must) /, " "));
      if (!result) continue;
      if (section === "expected" || section === "desired" || (!section && want)) expected.add(result);
      else if (!want && (section === "actual" || section === "current")) actual.add(result);
      else if (!section) context.add(result);
    }
  }
  const facts = [
    context.size && "Context includes " + [...context].slice(0, 2).join(", "),
    steps.length && "Reported actions include " + steps.join(", "),
    actual.size === 1 && "Reported outcome includes " + [...actual][0],
    expected.size === 1 && "Requested outcome includes " + [...expected][0],
  ].filter(Boolean);
  return facts.length ? "Unverified issue details. " + facts.join(". ") + "." : "";
}
